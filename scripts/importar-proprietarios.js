/**
 * Importa os proprietários (NIF + nome) do Excel para a tabela `proprietarios`.
 *
 *   npm run db:proprietarios                      → usa o único .xlsx na raiz do projeto
 *   npm run db:proprietarios -- "caminho/ficheiro.xlsx"
 *
 * Substitui o conteúdo da tabela por inteiro, numa transação: correr outra vez
 * com um Excel atualizado deixa a tabela igual ao Excel, sem duplicados.
 *
 * Lê o .xlsx sem dependências: um .xlsx é um zip de XML, e o Node já traz o zlib.
 * Não imprime nomes nem NIFs — só contagens.
 */
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { pool } from "../server/db.js";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const COLUNA_NIF = "nif proprietario";
const COLUNA_NOME = "nome proprietario";

// ── Zip ──────────────────────────────────────────────────────────────────

/** Devolve uma função que lê, como texto, um ficheiro de dentro do zip. */
function abrirZip(buffer) {
    let fim = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            fim = i;
            break;
        }
    }
    if (fim < 0) throw new Error("O ficheiro não parece ser um .xlsx válido.");

    const entradas = new Map();
    const total = buffer.readUInt16LE(fim + 10);
    let p = buffer.readUInt32LE(fim + 16);

    for (let n = 0; n < total; n++) {
        if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error("Índice do .xlsx corrompido.");

        const tamNome = buffer.readUInt16LE(p + 28);
        const tamExtra = buffer.readUInt16LE(p + 30);
        const tamComentario = buffer.readUInt16LE(p + 32);

        entradas.set(buffer.toString("utf8", p + 46, p + 46 + tamNome), {
            metodo: buffer.readUInt16LE(p + 10),
            comprimido: buffer.readUInt32LE(p + 20),
            local: buffer.readUInt32LE(p + 42),
        });

        p += 46 + tamNome + tamExtra + tamComentario;
    }

    return (nome) => {
        const e = entradas.get(nome);
        if (!e) return null;

        const inicio = e.local + 30 + buffer.readUInt16LE(e.local + 26) + buffer.readUInt16LE(e.local + 28);
        const dados = buffer.subarray(inicio, inicio + e.comprimido);

        if (e.metodo === 0) return dados.toString("utf8");
        if (e.metodo === 8) return zlib.inflateRawSync(dados).toString("utf8");
        throw new Error(`Compressão não suportada (${e.metodo}) em ${nome}.`);
    };
}

// ── XML da folha de cálculo ──────────────────────────────────────────────

function descodificar(texto) {
    return texto.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
        const nomeadas = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
        if (e[0] !== "#") return nomeadas[e.toLowerCase()];
        return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    });
}

function atributo(etiqueta, nome) {
    return new RegExp(`\\s${nome}="([^"]*)"`).exec(etiqueta)?.[1];
}

/** Junta os <t> de um bloco, ignorando as leituras fonéticas (<rPh>). */
function textoDe(xml) {
    const limpo = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let texto = "";
    for (const m of limpo.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) texto += m[1];
    return descodificar(texto);
}

function indiceColuna(referencia) {
    let n = 0;
    for (const c of /^[A-Z]+/.exec(referencia)[0]) n = n * 26 + c.charCodeAt(0) - 64;
    return n - 1;
}

/** Linhas da primeira folha, como listas de texto. */
function lerPrimeiraFolha(ler) {
    const partilhadas = [];
    const xmlPartilhadas = ler("xl/sharedStrings.xml");
    if (xmlPartilhadas) {
        for (const m of xmlPartilhadas.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) partilhadas.push(textoDe(m[1]));
    }

    const livro = ler("xl/workbook.xml");
    const relacoes = ler("xl/_rels/workbook.xml.rels");
    const idFolha = /<sheet\b[^>]*\sr:id="([^"]+)"/.exec(livro)?.[1];
    const relacao = [...relacoes.matchAll(/<Relationship\b[^>]*>/g)]
        .map((m) => m[0])
        .find((etiqueta) => atributo(etiqueta, "Id") === idFolha);

    if (!relacao) throw new Error("Não encontrei a primeira folha do Excel.");

    let alvo = atributo(relacao, "Target").replace(/^\//, "");
    if (!alvo.startsWith("xl/")) alvo = `xl/${alvo}`;

    const linhas = [];
    for (const linha of ler(alvo).matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        if (!linha[1]) continue;

        const valores = [];
        for (const celula of linha[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const [, atributos, conteudo = ""] = celula;
            const tipo = atributo(atributos, "t");
            const v = /<v>([\s\S]*?)<\/v>/.exec(conteudo)?.[1];

            let texto = "";
            if (tipo === "s" && v !== undefined) texto = partilhadas[Number(v)] ?? "";
            else if (tipo === "inlineStr") texto = textoDe(conteudo);
            else if (v !== undefined) texto = descodificar(v);

            valores[indiceColuna(atributo(atributos, "r"))] = texto;
        }

        linhas.push(Array.from(valores, (x) => x ?? ""));
    }

    return linhas;
}

// ── Principal ────────────────────────────────────────────────────────────

function normalizar(texto) {
    return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
}

async function escolherFicheiro() {
    if (process.argv[2]) return path.resolve(process.argv[2]);

    const excels = (await fs.readdir(RAIZ)).filter((f) => f.toLowerCase().endsWith(".xlsx"));
    if (excels.length !== 1) {
        throw new Error(
            excels.length === 0
                ? "Nenhum .xlsx na raiz do projeto. Indique o caminho: npm run db:proprietarios -- \"ficheiro.xlsx\""
                : `Há ${excels.length} .xlsx na raiz. Indique qual: npm run db:proprietarios -- "ficheiro.xlsx"`,
        );
    }

    return path.join(RAIZ, excels[0]);
}

try {
    const ficheiro = await escolherFicheiro();
    console.log(`A ler ${path.basename(ficheiro)}…`);

    const [cabecalho = [], ...dados] = lerPrimeiraFolha(abrirZip(await fs.readFile(ficheiro)));
    const colunas = cabecalho.map(normalizar);
    const iNif = colunas.indexOf(COLUNA_NIF);
    const iNome = colunas.indexOf(COLUNA_NOME);

    if (iNif < 0 || iNome < 0) {
        throw new Error(`O cabeçalho tem de ter as colunas "Nif Proprietario" e "Nome Proprietario".`);
    }

    const pares = new Map();
    let ignoradas = 0;

    for (const linha of dados) {
        const nif = String(linha[iNif] ?? "").trim().toUpperCase();
        const nome = String(linha[iNome] ?? "").trim().replace(/\s+/g, " ");

        if (!nif || !nome) {
            ignoradas += 1;
            continue;
        }

        pares.set(`${nif}\u0000${nome}`, { nif, nome });
    }

    // A tabela pode ainda não existir se o deploy não correu: o esquema é idempotente.
    await pool.query(await fs.readFile(path.join(RAIZ, "db", "schema.sql"), "utf8"));

    const cliente = await pool.connect();
    try {
        await cliente.query("begin");
        await cliente.query("truncate table proprietarios");
        await cliente.query(
            "insert into proprietarios (nif, nome) select * from unnest($1::text[], $2::text[]) on conflict do nothing",
            [[...pares.values()].map((p) => p.nif), [...pares.values()].map((p) => p.nome)],
        );
        await cliente.query("commit");
    } catch (erro) {
        await cliente.query("rollback");
        throw erro;
    } finally {
        cliente.release();
    }

    console.log(`Linhas no Excel:            ${dados.length}`);
    console.log(`Sem NIF ou nome (ignoradas): ${ignoradas}`);
    console.log(`Proprietários importados:   ${pares.size}`);
} catch (erro) {
    console.error("Falha na importação:", erro.message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
