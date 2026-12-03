#!/usr/bin/env bash
#
# Copia os dados do Postgres do Supabase para o Postgres do Render.
#
#   ORIGEM_URL='postgresql://...pooler.supabase.com:5432/postgres' \
#   DESTINO_URL='postgresql://...frankfurt-postgres.render.com/...' \
#   bash scripts/migrar-supabase-para-render.sh
#
# ORIGEM_URL  : connection string do Supabase (Session pooler, porta 5432).
# DESTINO_URL : External Database URL do Render (a Internal só funciona dentro do Render).
#
# O que faz, por ordem:
#   1. Cópia de segurança completa do schema public do Supabase em backups/.
#   2. Aplica db/schema.sql no destino (mesmo script que o deploy corre).
#   3. Numa única transação: esvazia as três tabelas do destino e carrega os
#      dados da origem. Esvaziar é necessário porque um deploy pode já ter
#      corrido db:semear no Render, e as contas semeadas chocariam com as do
#      Supabase no unique do email. Se algo falhar, o destino fica como estava.
#   4. Compara as contagens de linhas de origem e destino.
#
# A origem nunca é alterada: só se lê dela.
# Não precisa de pg_dump instalado: usa a imagem oficial do Postgres no Docker.

set -euo pipefail

: "${ORIGEM_URL:?Defina ORIGEM_URL (connection string do Supabase).}"
: "${DESTINO_URL:?Defina DESTINO_URL (External Database URL do Render).}"

if [[ "$ORIGEM_URL" == "$DESTINO_URL" ]]; then
    echo "ORIGEM_URL e DESTINO_URL são iguais. Abortado." >&2
    exit 1
fi
if [[ "$DESTINO_URL" == *supabase* ]]; then
    echo "DESTINO_URL aponta para o Supabase: o destino vai ser esvaziado. Abortado." >&2
    exit 1
fi

# pg_dump tem de ser da mesma versão do servidor ou mais recente.
IMAGEM="postgres:17"
TABELAS=(utilizadores sessoes verificacoes)

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
PASTA_BACKUP="$RAIZ/backups"
mkdir -p "$PASTA_BACKUP"
CARIMBO="$(date +%Y%m%d-%H%M%S)"
BACKUP="$PASTA_BACKUP/supabase-public-$CARIMBO.sql"
DADOS="$PASTA_BACKUP/supabase-dados-$CARIMBO.sql"

# Corre um binário do Postgres no Docker. As URLs vão por variável de ambiente
# para não aparecerem na lista de processos.
pg() {
    docker run --rm -i --network host \
        -e ORIGEM_URL -e DESTINO_URL \
        "$IMAGEM" "$@"
}

contar() {
    local url_var="$1" sql=""
    for t in "${TABELAS[@]}"; do
        sql+="select '$t' as tabela, count(*) from public.$t union all "
    done
    sql="${sql% union all } order by 1;"
    pg sh -c "psql \"\$$url_var\" -X -A -t -F' ' -c \"$sql\""
}

echo "==> 1/4 Cópia de segurança do Supabase → $BACKUP"
pg sh -c 'pg_dump "$ORIGEM_URL" --schema=public --no-owner --no-privileges' > "$BACKUP"

echo "==> 2/4 Esquema no destino (db/schema.sql)"
pg sh -c 'psql "$DESTINO_URL" -X -q -v ON_ERROR_STOP=1' < "$RAIZ/db/schema.sql"

echo "==> 3/4 Dados: Supabase → Render"
args=()
for t in "${TABELAS[@]}"; do args+=(--table="public.$t"); done
pg sh -c "pg_dump \"\$ORIGEM_URL\" --data-only --no-owner --no-privileges ${args[*]}" > "$DADOS"

{
    echo "truncate table public.verificacoes, public.sessoes, public.utilizadores cascade;"
    cat "$DADOS"
} | pg sh -c 'psql "$DESTINO_URL" -X -q -1 -v ON_ERROR_STOP=1'

echo "==> 4/4 Contagens"
ORIGEM="$(contar ORIGEM_URL)"
DESTINO="$(contar DESTINO_URL)"
printf '%-14s %8s %8s\n' tabela supabase render
paste -d' ' <(echo "$ORIGEM") <(echo "$DESTINO" | awk '{print $2}') |
    awk '{printf "%-14s %8s %8s\n", $1, $2, $3}'

if [[ "$ORIGEM" != "$DESTINO" ]]; then
    echo "As contagens não coincidem. Não troque a DATABASE_URL antes de investigar." >&2
    exit 1
fi

echo
echo "Migração concluída. Cópia de segurança em: $BACKUP"
echo "Próximo passo: no serviço web do Render, mude DATABASE_URL para a Internal Database URL."
