# Validação DEV — armazenamento/RPC — 12/12/2026

## Escopo e estado

Implementação no ViperConnect/unoapi-cloud. Código, build e frontend locais;
nenhuma aplicação na VPS, restart, commit, push, tag ou imagem de release.
Os diffs anteriores de mensagens/mídia e IPv6 foram preservados. Não se alterou
o código VoIP nesta implementação nem se conectaram contas reais de WhatsApp.

Plano: [session-storage-rpc-performance-plan.md](session-storage-rpc-performance-plan.md).
Operação/ENV: [guia de recursos](../docs-site/guide/resource-metrics.md).

## Implementação efetiva

- Uma fila exclusiva de respostas por cliente/conexão ativa, com correlation ID,
  publisher confirm, mandatory return, bloqueio/drain e limpeza por geração.
  Inicialização falha tem backoff de 1s; fila sem consumidor expira em 60s.
- Mapas/bytes pendentes limitados, incluindo publicação ainda sem confirm após
  falha da resposta. Timeout de confirmação descarta somente o canal RPC.
  Durante fechamento atrasado, a quota permanece retida e novos canais aguardam
  a limpeza; o teste de regressão reproduziu a falha antes do ajuste e passou
  depois, incluindo retomada e liberação de todas as pendências.
- Limites globais/por escopo e reserva para identidade. Leituras simultâneas
  equivalentes compartilham trabalho; não há cache de resultados concluídos.
- Mutações não são deduplicadas/republicadas pelo transporte. Resultado incerto
  após publicação é distinto de ausência inequívoca de rota. Jobs incertos
  seguem o caminho não-repetível/dead-letter existente para reconciliação.
- Até 16 SELECTs preparados por conexão Uno, apenas com bindings pequenos.
  O experimento local com `expandedSQL` comprovou que o Node mantém bindings:
  writes/BLOBs/parâmetros grandes foram excluídos para não reter mídia em RAM.
- Diagnósticos agregados/limitados no Manager, sem argumentos, SQL textual,
  conteúdo ou séries por telefone. Buffer Redis não replica o campo `workload`;
  ele fica somente na última amostra/índice S3, fora dos rollups dos gráficos.
- Preservados writer canônico, owner/geração, fila de identidade, prazo de
  leituras, WAL, `synchronous=FULL`, page-cache e arquivos persistentes.

## Testes executados

1. Suíte completa final com cobertura: **504 suítes / 5.280 testes aprovados**;
   5 suítes / 42 testes opcionais ignorados; zero falhas nessa execução.
   Cobertura global: statements 74,07%, branches 64,54%, functions 75,77%,
   lines 76,11%. Não se reduziram thresholds nem se removeram testes legados.
2. Após os últimos ajustes de limpeza/backoff e precisão da espera, bateria
   focada: **59 testes / 5 suítes aprovados**, incluindo inicialização recusada,
   reconexão, quota, retorno antes do confirm, respostas duplicadas/fora de
   ordem, canal antigo, cancelamento, timeout, retorno sem rota e buffers retidos.
   Inclui legado sem timestamp, agregação de métricas e renderização do Manager.
3. Testes SQLite/recursos: cache não retém BLOBs/writes; bindings são atualizados,
   DDL/close liberam referências; buffer/rollups não multiplicam diagnósticos;
   auth/owner/geração e respostas de erro permanecem protegidos.
4. `npm run build`, typecheck do runtime/frontend e verificação do grafo de
   dependências Zapo-only passaram. OpenAPI JSON/referência/Postman regenerados;
   validador: 69 páginas, 181 caminhos, 229 operações.

### Integração com serviços reais, dados sintéticos

`scripts/validate-storage-rpc-e2e.cjs` exercitou o wrapper RPC público, handler
real do owner, RabbitMQ, SQLite e Valkey privados em loopback. O leitor de
configuração foi injetado para usar somente fixtures Valkey, sem bootstrap,
subscriber de manutenção ou credenciais de sessões. Não é um teste de boot
completo da stack ou de conexão/entrega no WhatsApp.

- 50 gravações ordenadas e 50 leituras concorrentes equivalentes;
- isolamento de duas sessões, rejeição de geração/owner divergentes;
- deadline expirado rejeitado antes da consulta de configuração;
- escrita que conclui após timeout, sem replay, reconciliada pelo estado;
- uma fila de resposta, zero pendências/bytes/confirmations retidos ao final;
- gravação/leitura do buffer real Valkey sem cópias de `workload` nos pontos.

### Linux

Container descartável, limitado a 256 MiB/1 CPU, em rede interna com o RabbitMQ
do laboratório: **100 RPCs/leituras SQLite aprovados**, uma fila de resposta,
zero falhas/pendências. Node 24.21.0 e SQLite 3.53.4. O `dist` daquela revisão foi copiado
para um container com dependências de imagem de laboratório já existente,
sem hostpaths. Não foi construída uma nova imagem unificada de release.
Este ensaio antecedeu os ajustes finais de limpeza/backoff, fechamento atrasado
e precisão das métricas; estes passaram nos testes focados, suíte completa e
integração real local, sem repetir o ensaio Linux.

### Interface

Skill Playwright: navegador real, fixture visual com os módulos/CSS compilados
do Manager, sem API/sessões reais. Desktop 1366×900 e mobile 390×844; console
sem erros/avisos. Página mobile com largura 390, sem overflow global; tabelas
com rolagem interna. Seleção de período e fechamento dos detalhes funcionaram.
Não foi testada operação real de reinício/logs, fora do escopo desta mudança.

## Carga comparativa

`scripts/validate-storage-rpc-performance.cjs`, executado com 20 segundos por
patamar a 10/25/50/100 RPC/s, para cada variante. Quatro bancos/60 mil registros
sintéticos, aproximadamente 29,3 MiB de payload lógico; 20% de escritas e 80%
de leituras, um consumidor com prefetch 1. Request queue durável e publicação
persistent; nenhum arquivo de áudio, agenda ou dado de produção.

A variante antiga reproduz o ciclo de fila/consumer por RPC e prepare por
leitura; a nova usa o cliente implementado/cache de leitura. Responder de
laboratório, não boot completo do worker Zapo. O mesmo processo executa as
variantes sequencialmente; cache do SO não foi esvaziado e RSS entre variantes
não comprova economia de RAM. CPU RabbitMQ é delta do cgroup com limite de 1 CPU.
O ensaio não teve isolamento exclusivo dos recursos do host Windows; esses
números são uma comparação de laboratório, não um benchmark de produção.

| RPC/s | p95 antigo → novo | CPU RabbitMQ antigo → novo | Filas de resposta antigas → nova |
| --- | --- | --- | --- |
| 10 | 140,77 → 9,64 ms | 5,39% → 1,68% | 200 → 1 |
| 25 | 38,72 → 14,75 ms | 12,35% → 4,17% | 500 → 1 |
| 50 | 59,65 → 15,29 ms | 21,65% → 6,41% | 1.000 → 1 |
| 100 | 14.883,44 → 12,45 ms | 27,35% → 9,02% | 2.000 → 1 |

Todos os 7.400 pedidos das fases sustentadas concluíram, sem falhas ou backlog
residual. A fila compartilhada é a mesma conexão nos quatro patamares; a coluna
"1" não significa uma fila nova a cada patamar. No patamar de 100/s, prepares
medidos caíram de 2.000 para 400: as escritas continuam sem cache de statements.
Espera p95 do novo a 25/s foi 10 ms (critério proposto: abaixo de 500 ms).

Na rajada adicional, a sessão quente admitiu oito pedidos e recusou 72 antes
da publicação; a memória/pendências permaneceram limitadas. Uma escrita aceita
concluiu após o timeout e foi encontrada uma vez, sem republicação. Terminou
com zero pendências, bytes retidos e confirms pendentes. O timeout intencional
é falha injetada, não falha da fase sustentada.

O ensaio sustentado foi seguido por testes focados dos ajustes de backoff/limpeza,
fechamento atrasado de canal e precisão de métricas. Não se atribui a esses
testes ganho de latência adicional.

Após o build final, repetiu-se também um smoke de dois segundos por patamar
nas duas variantes: **740 pedidos concluídos, zero falhas/backlog**, uma fila
de resposta no cliente novo. Os testes adicionais de rajada/timeout passaram,
com zero pendências/bytes/confirms ao final. Esse smoke verifica o pacote final;
não substitui nem recalcula a tabela do ensaio sustentado acima.

## Limites e próximo gate

Não foi identificado ainda o SQL dominante da carga real dentro do SDK. Não
se introduziram pool de writers/readers, novos índices, page-cache maior,
descarte de filas ou mudanças de auth/Signal para compensar isso. O resultado
do laboratório não comprova que todo I/O/swap ou lentidão de produção desapareceu.

Próximo passo: empacotar/validar imagem e preparar rollback; aplicação depende
de autorização separada e guardas de chamadas/armazenamento. Preservar Compose,
âncoras, volumes e hostpaths existentes. Não limpar `.dead`/`.delayed` ou filas
antigas manualmente. Filas de resposta antigas expiram com as conexões antigas;
as de negócio e seus contratos permanecem compatíveis com rollback.

No canário, observar fila/idade/erros, CPU/I/O/RAM e fingerprints, além de envios,
recibos, agenda e chamadas reais. Confirmar a versão instalada; não considerar
esta documentação ou o build local como atualização da VPS.

## Encerramento do laboratório

Os containers sintéticos RabbitMQ/Valkey foram parados e removidos pelo
`--rm`, sem tocar nos demais serviços DEV. Preview e navegador de validação
foram encerrados. Fontes, testes, documentação, `dist` e frontend compilado
permanecem no checkout.

A política da ferramenta bloqueou a exclusão do diretório descartável abaixo;
não se tentou contornar a restrição. Ele continua preservado, com **484.331.254
bytes (aproximadamente 462 MiB)** de logs, coberturas, caches e fixtures visuais.
A inspeção não encontrou `.git` nem reparse points. A limpeza permanece pendente
por esse bloqueio, não deve ser anunciada como concluída:

`C:\Users\caita\AppData\Local\Temp\viper-rpc-dev-3c83c9e7d4a4455792f4ff0f49f0143c`
