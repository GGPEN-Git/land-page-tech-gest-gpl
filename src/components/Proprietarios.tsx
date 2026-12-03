import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, Loader2, Search, X } from "lucide-react";
import { listarProprietarios, type PaginaProprietarios } from "../lib/api";
import { formatarNumero } from "../lib/arcgis";

/** Espera depois da última tecla antes de pesquisar, para não fazer um pedido por letra. */
const ESPERA_PESQUISA_MS = 300;

interface ProprietariosProps {
    onFechar: () => void;
}

/**
 * Lista de proprietários (nome e NIF), importada do Excel das matrizes.
 *
 * Só admin. O botão escondido é conveniência; quem protege os dados é o
 * exigirAdmin da rota /api/proprietarios.
 */
export function Proprietarios({ onFechar }: ProprietariosProps) {
    const [termo, setTermo] = useState("");
    const [termoAplicado, setTermoAplicado] = useState("");
    const [pagina, setPagina] = useState(1);
    const [dados, setDados] = useState<PaginaProprietarios | null>(null);
    const [aCarregar, setACarregar] = useState(true);
    const [erro, setErro] = useState<string | null>(null);

    useEffect(() => {
        const espera = setTimeout(() => {
            setTermoAplicado(termo.trim());
            setPagina(1);
        }, ESPERA_PESQUISA_MS);

        return () => clearTimeout(espera);
    }, [termo]);

    useEffect(() => {
        // Uma resposta antiga não pode sobrepor-se à de uma pesquisa mais recente.
        let atual = true;
        setACarregar(true);

        listarProprietarios(termoAplicado, pagina)
            .then((resposta) => {
                if (!atual) return;
                setDados(resposta);
                setErro(null);
            })
            .catch((e) => {
                if (atual) setErro(e instanceof Error ? e.message : "Não foi possível obter os proprietários.");
            })
            .finally(() => {
                if (atual) setACarregar(false);
            });

        return () => {
            atual = false;
        };
    }, [termoAplicado, pagina]);

    const totalPaginas = dados ? Math.max(1, Math.ceil(dados.total / dados.porPagina)) : 1;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-8">
            <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2 }}
                role="dialog"
                aria-modal="true"
                aria-label="Proprietários"
                className="w-full max-w-3xl h-full max-h-[720px] flex flex-col bg-[#0b1c38] rounded-2xl shadow-2xl overflow-hidden"
            >
                <header className="shrink-0 flex items-center justify-between gap-4 px-6 py-4 bg-[#12294d]">
                    <div className="min-w-0">
                        <h2 className="text-white text-base font-semibold">Proprietários</h2>
                        <p className="text-white/50 text-xs">
                            {dados
                                ? `${formatarNumero(dados.total)} ${termoAplicado ? "encontrados" : "no total"}`
                                : " "}
                        </p>
                    </div>

                    <button
                        type="button"
                        onClick={onFechar}
                        aria-label="Fechar"
                        className="w-8 h-8 rounded-md flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </header>

                <div className="shrink-0 px-6 pt-5 pb-3">
                    <label className="relative block">
                        <span className="sr-only">Pesquisar por nome ou NIF</span>
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/40" />
                        <input
                            type="search"
                            value={termo}
                            onChange={(e) => setTermo(e.target.value)}
                            placeholder="Pesquisar por nome ou NIF"
                            autoFocus
                            className="w-full bg-transparent border border-white/20 rounded-md pl-9 pr-3 py-2 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-white/50"
                        />
                    </label>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-6">
                    {erro ? (
                        <p role="alert" className="rounded-md bg-[#5c1414]/50 border border-[#e08a8a]/30 px-4 py-3 text-sm text-[#e08a8a]">
                            {erro}
                        </p>
                    ) : !dados ? (
                        <p className="text-sm text-white/50">A carregar…</p>
                    ) : dados.proprietarios.length === 0 ? (
                        <p className="text-sm text-white/50 py-4">
                            {termoAplicado
                                ? "Nenhum proprietário corresponde à pesquisa."
                                : "Ainda não foram importados proprietários."}
                        </p>
                    ) : (
                        <table className={`w-full text-sm transition-opacity ${aCarregar ? "opacity-50" : ""}`}>
                            <thead className="sticky top-0 bg-[#0b1c38]">
                                <tr className="text-left text-white/50 text-[11px] uppercase tracking-[0.15em]">
                                    <th className="py-2 pr-4 font-semibold">Nome</th>
                                    <th className="py-2 font-semibold">NIF</th>
                                </tr>
                            </thead>

                            <tbody>
                                {dados.proprietarios.map((p) => (
                                    <tr key={`${p.nif}|${p.nome}`} className="border-t border-white/5">
                                        <td className="py-2 pr-4 text-white">{p.nome}</td>
                                        <td className="py-2 text-white/80 font-mono text-xs whitespace-nowrap">{p.nif}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                <footer className="shrink-0 flex items-center justify-between gap-4 px-6 py-3 border-t border-white/10">
                    <span className="flex items-center gap-2 text-xs text-white/50">
                        {aCarregar && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Página {pagina} de {totalPaginas}
                    </span>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setPagina((p) => p - 1)}
                            disabled={pagina <= 1 || aCarregar}
                            className="flex items-center gap-1 px-3 py-1.5 rounded-md text-xs text-white/70 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
                        >
                            <ChevronLeft className="w-4 h-4" />
                            Anterior
                        </button>

                        <button
                            type="button"
                            onClick={() => setPagina((p) => p + 1)}
                            disabled={pagina >= totalPaginas || aCarregar}
                            className="flex items-center gap-1 px-3 py-1.5 rounded-md text-xs text-white/70 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
                        >
                            Seguinte
                            <ChevronRight className="w-4 h-4" />
                        </button>
                    </div>
                </footer>
            </motion.div>
        </div>
    );
}
