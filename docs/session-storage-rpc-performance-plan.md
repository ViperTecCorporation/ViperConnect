# Plano de redução do gargalo de armazenamento/RPC

Status: núcleo implementado e validado em DEV; resultados e limites abaixo.
Data: 12/12/2026, America/Cuiaba. Sem autorização de deploy neste plano.

## Implementado nesta etapa

- Cliente RPC reutilizável com canal dedicado, confirmações, backpressure,
  quotas, reserva de posições para identidade, tratamento de reconexão e limpeza.
  Até confirmações atrasadas conservam quota; elas não liberam crescimento oculto
  nos buffers do publisher. Fila de resposta sem consumidor tem expiração de 60s.
  Fechamento atrasado conserva quota e impede acumular canais substitutos.
- Compartilhamento apenas de leituras simultâneas e isolamento por contexto;
  mutações cercam leituras anteriores e resultados incertos não disparam replay
  automático do job. Retorno inequívoco sem rota permanece falha retryable.
- Cache de até 16 SELECTs pequenos por conexão, com restrição de bindings.
  Node SQLite mantém valores vinculados: não se cacheiam writes, BLOBs ou
  parâmetros grandes. Não há cache de resultados, mudança de WAL ou de durabilidade.
- Telemetria agregada de RPC/owner/SQL e detalhe desktop/mobile no Manager.
  Somente a última amostra/índice carrega diagnósticos; o ring buffer e rollups
  não multiplicam esse conteúdo. Não se exportam argumentos ou SQL textual.
- Laboratórios repetíveis de carga e integração em `scripts/validate-storage-rpc-*.cjs`.
  Suíte completa, build, contratos e ensaio Linux também executados.

Pool de readers, novos índices e mudanças de page-cache **não foram introduzidos**:
dependem do fingerprint dominante na carga real, ainda não identificado. Esta
parte era condicional, não licença para criar writers ou alterar Signal/auth.
A validação sintética demonstra a melhoria do transporte e da preparação SQL;
não comprova que toda a pressão de disco/SDK de produção desapareceu. O canário
com as métricas novas continua obrigatório antes de declarar o incidente encerrado.

## Evidência e limites do diagnóstico

Na coleta de produção de 12/12, aproximadamente 11h11–11h19:

- A fila `unoapi.session-storage.server_1` tinha 799, depois 786 e 767 operações
  prontas, com um consumidor. A fila `.identity` estava sem backlog na leitura.
- Foram observadas 771 filas temporárias `amq.gen-*`. Criação/remoção de filas
  chegaram a 16–22/s, e houve `503 session_storage_worker_unavailable` nos logs.
- O worker liderou o I/O de leitura em uma amostra de cinco segundos, cerca de
  6 MiB/s. Em três amostras de oito segundos, iowait foi 9–19% e CPU ociosa 61–71%.
- Havia paginação e swap ocupada. Isto agrava latência, mas swap ocupada, sozinha,
  não comprova thrashing nem explica qual consulta é lenta. Disco tinha 98 GB livres.
- Logs de worker/web estavam majoritariamente em debug. O túnel registrava
  cancelamentos em fotos de perfil e participantes de grupos; cancelamento do
  cliente não prova que esses endpoints são a causa primária da lentidão.

Não foi identificado ainda o fingerprint SQL responsável. A fila mistura
operações de leitura e escrita: não tratar todo o backlog como consulta
descartável. As mensagens em `.delayed`, `.dead` e quarentena não equivalem,
automaticamente, a envios perdidos; não limpar/reprocessar essas filas.

## Proteções existentes a preservar

- `src/services/session_storage/identity_queue.ts`: leituras locais de identidade
  têm fila separada e allowlist; não mover mutações ou trabalho de rede para ela.
- `rpc_deadline.ts`: leituras explícitas expiram em 15 segundos, antes de efeitos
  no owner. Mutações aceitas não podem receber cancelamento fictício por timeout.
- `rpc.ts`: manter owner, geração, isolamento de sessão, estado de migração e
  ausência de retry automático. Legado enfileirado continua compatível.
- `database.ts`: SQLite usa `DatabaseSync`, WAL, `synchronous=FULL` e orçamento
  pequeno de cache. Aumentar prefetch não torna SQL síncrono paralelo.
- Manter o writer canônico/integração SDK, leases, write fences, backups íntegros,
  restauração e contratos de mensagens/status. Não enfraquecer durabilidade.
- Áudio VoIP permanece fora do RabbitMQ. Este plano não altera SIP, codecs ou apps.

## Etapa 1 — observar e corrigir o transporte RPC

1. Medir por operação permitida: volume, espera na fila, tempo de execução,
   timeout, erro, pendências e bytes. Separar espera de execução. Para SQL, usar
   identificador estável da consulta, nunca SQL com parâmetros, telefones,
   credenciais ou conteúdo. Agregar em buckets limitados, sem log por sucesso.
2. Extrair de `src/amqp.ts` um cliente RPC pequeno em `src/services`, mantendo
   a assinatura pública e o envelope `replyTo`/`correlationId` atuais.
3. Usar uma fila exclusiva/auto-delete de respostas e um consumidor por conexão
   do processo chamador, reutilizados entre operações. Um mapa de `correlationId`
   resolve a promessa correta; não criar/cancelar consumidor e fila por chamada.
4. Usar canal dedicado para a recepção RPC, sem alterar QoS dos consumidores de
   negócio. Inicialização concorrente deve ser single-flight e vinculada à
   encarnação da conexão. Recriar somente após reconexão efetiva.
5. Tratar `drain`, bloqueio do broker e confirmações de publicação. Confirm do
   RabbitMQ não prova execução SQL. Na perda do canal, encerrar timers/mapas;
   distinguir falha antes de publicar de resultado incerto após publicação.
6. Ignorar com segurança respostas tardias/desconhecidas, sem entregar resposta
   de outra sessão. Não republicar automaticamente operação potencialmente aceita.

Esta etapa reduz churn do RabbitMQ; sozinha não garante eliminar a fila SQL.
O servidor atual já responde ao `replyTo`, permitindo primeiro validar a troca
do cliente sem mudar nomes das filas de negócio ou os produtores antigos.

## Etapa 2 — controlar entrada e evitar trabalho repetido

- Criar limites de pendências globais, por owner e por sessão, com justiça entre
  sessões e capacidade reservada para operações críticas. Padrões implementados:
  64 pendências por chamador e 8 por escopo de fila/sessão, calibráveis no canário.
  Os containers atuais de produção não receberam essas alterações.
- Admissão deve ocorrer antes da publicação. Quando cheia, a leitura recebe erro
  explícito de ocupação, sem retornar lista vazia/sucesso e sem retry em loop.
  Propagar pressão aos jobs produtores sem ACK antecipado ou perda de trabalho.
- Não liberar uma mutação incerta como se tivesse sido cancelada, permitindo
  republicações ilimitadas. Reconciliar com identificador estável/recibo quando
  houver suporte; manter resultado incerto explícito nos demais casos. Não
  prometer exactly-once distribuído com SDK/rede.
- Deduplicar somente leituras equivalentes em andamento, com chave contendo
  owner, sessão, geração, operação e argumentos canônicos. Não deduplicar writes.
- Avaliar cache curto apenas para metadados repetidos de foto/grupo/estado.
  Limites por bytes e entradas, TTL e invalidação por geração/evento são
  obrigatórios. Não cachear arquivos de mídia, contatos completos ou mensagens.
- Cliente HTTP desconectado pode desistir da espera; isto não cancela uma escrita
  aceita nem uma leitura compartilhada ainda necessária a outro solicitante.
- Não usar purge, TTL indiscriminado ou descarte por tamanho na fila de mutações.

## Etapa 3 — remover o custo SQL dominante, com medição

1. Escolher os fingerprints dominantes encontrados na etapa 1. Usar fixtures
   sintéticas e `EXPLAIN QUERY PLAN`; não rodar consultas integrais adicionais
   em produção para descobrir o custo.
2. Corrigir scans, contagens repetidas, N+1, preparação repetida e paginação
   custosa quando comprovados. Índices e caches devem ter orçamento e plano de
   migração/rollback; não criar índices síncronos pesados durante atendimento.
3. Preservar um writer autorizado e a ordem das mutações de cada sessão.
   Não aumentar consumidores/prefetch globalmente como solução automática.
4. Se leituras pesadas ainda bloquearem o event loop, testar pool pequeno de
   readers realmente read-only, sem carregar SDK inteiro por thread, com limite
   total de conexões/cache/RAM e sem permitir DDL, criação de bancos ou writes.
   Validar WAL, snapshot, owner/geração e fechamento antes de restore/migração.
   A classe atual inicializa schema: não reutilizá-la cegamente como reader.
5. Escritas e leituras que exigem consistência transacional ficam no caminho
   canônico. Não mover Signal/auth, socket ou writer do SDK para outro executor
   sem contrato e testes próprios. Paralelismo entre bancos só entra se medido.

## Etapa 4 — logs, memória e isolamento operacional

- Propor `info` como nível operacional, com debug temporário e delimitado para
  diagnóstico. Isso exige configuração/aplicação posterior; não foi alterado.
- Contabilizar RAM real do processo/container e caches limitados; não multiplicar
  caches por sessão/thread sem orçamento global. Cache SQLite não é limite de RSS.
- Tratar capacidade/swap dos outros serviços separadamente. Não executar
  `swapoff`, limpar caches do SO ou reiniciar serviços para mascarar o gargalo.
- Acrescentar indicadores leves ao gerenciador: pendências, idade das operações,
  latência por classe, recusas por ocupação e churn RPC. Reutilizar retenção
  limitada/arquivo existente, sem séries por telefone ou crescimento no Redis.

## Validação sintética antes de qualquer aplicação

- Fixtures locais descartáveis: várias sessões/gerações e bancos pequenos,
  maiores que o cache de teste. Não copiar agenda, mídia ou credenciais reais.
- Comparar versão anterior e nova sob a mesma carga, mix, limites e dataset:
  10, 25 e 50 RPC/s sustentados; rajada de 100/s. O mix será parametrizável,
  não uma alegação de reprodução exata da produção ainda sem perfil por operação.
- Medir queue age/p95/p99, throughput útil, CPU Rabbit/worker, I/O, event-loop lag,
  RSS, caches, filas/consumidores e mapa de pendências. Registrar warm/cold cache.
- Falhas: broker desconecta/reconecta, canal fecha, publisher bloqueia, timeout,
  resposta tardia/duplicada/fora de ordem, cliente HTTP aborta, sessão quente
  concorre com fria, mudança de geração, backup/restore/migração e retry de job.
- Verificar isolamento entre sessões/empresas, ordem/ausência de perda nas
  gravações, resultado incerto explícito e ausência de duplicação de efeitos.
- Regressões: mensagens/status/ACK, mídia/fotos/grupos, agenda ERP, identidade,
  login/QR e compatibilidade entre versões. Não exigir dado real para o sintético.
- Rodar suítes aplicáveis, typecheck/build e validadores; atualizar guias PT/EN,
  OpenAPI/Postman quando houver alteração de erro/contrato, sem falsos sucessos.

### Critérios de aceite propostos, a comprovar em DEV

- Número de filas/consumidores de resposta constante por conexão, não proporcional
  às operações; nenhuma pendência/timer/consumer vazando após falhas e cooldown.
- Em 25 RPC/s sustentados no mix definido: sem crescimento contínuo de backlog;
  leituras simples com p95 de espera inferior a 500 ms e sem timeout sob carga
  normal. Operações pesadas têm orçamento próprio, não uma promessa de 500 ms.
- Na rajada: admissão e memória limitadas, erros de ocupação claros antes de
  publicar, sem perda de writes aceitos ou sessão fria bloqueada indefinidamente.
- Medir queda de CPU/churn e I/O contra baseline; não prometer percentual antes
  do experimento. RSS dentro do orçamento e sem crescimento progressivo por ciclo.

## Entrega e aplicação posterior

Sequência: transporte/telemetria → admissão/deduplicação → SQL identificado →
reteste completo. Não juntar a alteração a uma refatoração geral do provider.
Neste momento há outros diffs locais: preservá-los e separar esta implementação.

Após evidências em DEV, preparar artefato versionado e rollback compatível, sem
purge nem edição de volumes. Canary de produção depende de autorização e guardas
de chamadas/armazenamento livres; não reaproveitar permissões antigas de restart.
Monitorar melhora e regressões sob carga equivalente antes de considerar resolvido.
Não há deploy, restart, commit ou push implícitos neste documento.
