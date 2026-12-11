# Tracker - recuperacao da base migrada

Origem: pacote tracker-base-U5cfuo.tar.gz (SHA-256 aa18616c3635f7b41a393e8de56c5a431d1ab55e52b476cc0716b4942f0334d8), commit original 23fb5c2, build de 04/12/2026. A versao original pos-migracao nao estava presente como fonte.

- src/main.js: recuperado da arvore sintatica do JS publicado, retirando apenas o polyfill de build (Vite o gera quando necessario), com nomes de simbolos globais recuperados e formatacao. Variaveis locais ainda podem ter nomes curtos; nao e o fonte historico original.
- src/db.js e src/state.js: modulos extraidos do mesmo build, com nomes legiveis e contrato HTTP/versionamento preservados.
- server/, package.json, package-lock.json, Dockerfile, nginx.conf: copias da versao migrada. index.html e style.css: copias da origem, com as mesmas telas; favicon de producao continua no override existente, nao modificado aqui.
- Sem alteracao intencional de comportamento ou regra de negocio. Nenhum arquivo de banco, segredo, .env ou node_modules no pacote.
- A recuperacao deve ser aplicada somente no worktree feat/tracker-consolidacao. Nao publicar .env, node_modules ou dist historicos. A limpeza do indice Git deve ser feita antes de commit/publicacao e a exposicao historica de credenciais deve ser avaliada separadamente.

## Verificacao local

`node --experimental-vm-modules tests/parity.mjs CAMINHO_DIST_MIGRADO CAMINHO_FONTE`

Oito cenarios comparados com o build implantado: carregamento, edicao de prioridade/progresso/interacoes/respostas, falha PUT, reset, criacao rapida, graficos, exclusao de registros ficticios e nova consulta vazia. Comparam chamadas HTTP, metadados, KPIs e dados de graficos. O teste usa DOM, HTTP, Chart e Lucide simulados, sem banco real. A versao antiga do Git falhou por importar Vercel; a recuperada passou. Node --check sem erros em src/ e server/. A tentativa de navegador Chromium foi bloqueada pelo ambiente de execucao; falta build Vite, navegador real e PostgreSQL de homologacao. A exclusao total funcionou na simulacao do build atual; o bug relatado nao esta confirmado nem corrigido.

A API e o Dockerfile foram preservados, sem mudar a topologia Docker. O Dockerfile atual usa dist precompilado; gerar dist em etapa separada antes de testar uma imagem web. Revisar a esteira de build antes da publicacao definitiva.
