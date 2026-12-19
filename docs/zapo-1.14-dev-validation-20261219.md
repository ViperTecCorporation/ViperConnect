# Zapo 1.14 — validação DEV de 19/12/2026

Escopo: branch existente `mobile-primary`, ViperConnect 4.0.53, dados sintéticos.
Autorizado testar em DEV e publicar nova release após validação; sem deploy,
reinício de produção, conta real, envio real ou nova branch.

## Dependências e revisão

- Oficial: [Zapo v1.14.0](https://github.com/vinikjkkj/zapo/releases/tag/v1.14.0).
- `zapo-js` 1.14.0; `@zapo-js/store-redis` e `store-sqlite` 1.5.0,
  versões exatas no manifest e lockfile, instalação frozen concluída.
- `WaComms` e `WaNodeTransport` pristinos não mudaram em relação à 1.13.0.
  `WaClientFactory` mudou, mas preservou todas as âncoras auditadas. Guards de
  versão, âncoras e marcadores completos continuam obrigatórios em CJS/ESM.
  Os patches de payment, geração e inbound-liveness foram aplicados novamente.
- `WA_VERSION` não mudou: `2.3000.1055156383`. Não alteramos prioridade de
  override, recuperação 405, perfil Mobile Primary ou defaults de segurança.
- Os stores não mudaram suas declarações públicas; persistem `advAccountType`.
  SQLite acrescenta migração aditiva `0023_auth_credentials_adv_account_type`.
- Plugin próprio `@vipertec/zapo-voip` 1.0.0-viper.7 e serviço VoIP 0.1.76,
  revisão `f7b12960dc3dd4b745caf0fe81296aebdfa13679`, não foram atualizados.

Coex enrollment, agendamento/cancelamento e mídia newsletter são novidades
upstream, não capacidades novas da API Uno. Os fixes upstream do plugin VoIP
também não devem ser anunciados como incorporados pelo plugin vendorizado.

## Resultados confirmados

- Suite completa com coverage: **533 suítes / 5.755 testes passaram**;
  seis suítes / 46 testes ignorados; zero falhas (158,365 segundos).
- Lint, build frontend/runtime, grafo Zapo-only, lock e runtime mobile passaram.
  OpenAPI/Postman regenerados; documentação validada (69 páginas, 182 caminhos,
  230 operações) e VitePress compilado, somente com aviso de chunk acima de 500 kB.
- VoIP imutável: typecheck e build passaram. Execução serial igual ao CI:
  **585 testes passaram, oito ignorados, zero falhas** no Windows. A execução
  paralela inicial teve timeout de espera de estado em teste de gravação;
  não houve mudança de fonte/teste ou relaxamento de prazo. FFmpeg não está
  disponível neste host; o workflow Linux exige FFmpeg e valida os casos reais
  de gravação antes de publicar a imagem integrada.
- Casos focados: ClientZapo, envio, policy SDK, patches de transporte/liveness,
  backup manual, migração nativa e upgrade do store, automação HTTP/Redis.
- `zapo_114_store_upgrade`: SQLite real em memória, schema anterior sem coluna
  `adv_account_type`, migração oficial, identidade preservada, round-trip do
  campo novo e segunda aplicação idempotente. Pares antigos de backup seguem
  aceitos; pares desconhecidos continuam recusados.
- `session_storage_native_migration`: hash auth sintético preserva
  `adv_account_type=2` ao converter snapshot Redis para SQLite real, sem escrita
  na origem. Não replica nem altera contas de cliente.
- Automação: parser autenticado, HTTP → fila sintética → SQLite real → webhook
  HTTP local; Redis/Valkey real com chaves isoladas e teardown. Testa metadados,
  TTL limitado, conflito, IDs/correlação, retry, conclusão/replay sem novo envio,
  isolamento por sessão, escopo de backup/migração e mídia/interativos/Pix.

## Concorrência sintética

Cinco execuções com servidor fake oficial 1.5.0, dez sessões, 20 rodadas:

| Cenário | Enviadas / recebidas | Conectadas | Timeouts observados |
|---|---:|---:|---:|
| SDK Mobile, defaults | 200 / 200 | 10 | 0 |
| SDK Web, defaults | 200 / 200 | 10 | 0 |
| ClientZapo + SQLite real, defaults | 200 / 200 | 10 | 0 |
| SDK Web, flags PQ do servidor | 200 / 200 | 10 | 0 |
| ClientZapo + SQLite real, flags PQ do servidor | 200 / 200 | 10 | 0 |

Zero retorno prematuro de cliente offline; dez uploads de prekeys e keepalive
observados nos cenários com flags PQ. Nenhuma proteção desabilitada. Os scripts
usados são `validate-zapo-sdk-concurrency.cjs` e
`validate-zapo-adapter-concurrency.cjs`, com módulo fake-server temporário e
variáveis de laboratório apenas no processo. Nenhum parâmetro novo de produto.

Limites: `realAccounts=false`, `externalNetwork=false`, bootstrap completo de
worker não exercitado. O laboratório SDK injeta a fronteira do adapter; o
laboratório ClientZapo usa control-plane fixture, não Rabbit RPC real. Não
comprova interoperabilidade PQ ponta a ponta nem estabilidade em todas as
contas/redes/cargas reais. Nenhum teste autoriza operação de conta em produção.

## Atualização e recuperação

Atualizar web/broker/workers de forma coerente e preservar volumes, owners,
credenciais e backups. Não apagar locks/chaves, não parear novamente e não
executar a mesma conta em dois runtimes. Backup válido anterior é necessário
para qualquer rollback que envolva dados não suportados pelo runtime antigo.
Os novos pares de arquivo não são anunciados como aceitos por imagens antigas.

Builds, lint, grafo e documentação são gates separados antes da publicação.
Sucesso de workflow e digests das imagens devem ser verificados no GitHub/GHCR;
publicação não implica instalação, validação real ou deploy em produção.
