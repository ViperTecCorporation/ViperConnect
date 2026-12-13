# Instabilidade pós-4.0.48: investigação e isolamento de transporte

## Evidência e limites

Em 12/12/2026, entre aproximadamente 17h53 e 17h59 (America/Cuiaba), o worker
4.0.48 apresentou alternância repetida online/offline. A amostra saneada contém
998 `noise session not ready`, 169 `noise session is not established` e oito
`comms connection timeout after 10000ms`. As stacks de recibos passam por
`WaComms.sendFrame`, `WaNodeOrchestrator` e `handleIncomingMessageAck`.
Esses timeouts IQ são do transporte WhatsApp, não identificam por si só timeout
da RPC RabbitMQ. Não houve restart/OOM do container nem hostpaths de código.
O operador informou que o rollback para 4.0.47 estabilizou as sessões.

Isso confirma uma regressão no conjunto implantado, não isola sua origem:
4.0.48 mudou RPC/SQL e SDK/stores simultaneamente. A lacuna de geração abaixo
foi confirmada também na 1.12.2: os quatro métodos afetados são byte a byte
iguais aos da 1.13.0 nos pacotes pristinos auditados. Não atribuir a primeira queda
à Zapo, RPC, rede, PQ ou versão Web somente a partir desses erros secundários.

## RPC: comparação isolada

Executado `RPC_LAB_SECONDS=3 node scripts/validate-storage-rpc-performance.cjs`
com RabbitMQ 4.2.2 local e SQLite reais, quatro bancos, dataset sintético de
29,3 MiB e nenhum bootstrap de aplicação/conta/WhatsApp. O SDK instalado ficou
em 1.13.0 nos dois casos, mas este benchmark **não exercita uma conexão SDK**:
compara RPC/fila por chamada + prepare antigo com RPC compartilhada + cache SQL
novo. Não é uma matriz end-to-end SDK antigo/novo nem uma réplica da produção.

| Modelo | Operações/s | Concluídas em 3s | Erros | Latência p95 |
|---|---:|---:|---:|---:|
| Legado | 10 | 30 | 0 | 22,59 ms |
| Legado | 25 | 75 | 0 | 21,66 ms |
| Legado | 50 | 150 | 0 | 35,80 ms |
| Legado | 100 | 300 | 0 | 468,39 ms |
| Compartilhado | 10 | 30 | 0 | 6,70 ms |
| Compartilhado | 25 | 75 | 0 | 3,79 ms |
| Compartilhado | 50 | 150 | 0 | 3,39 ms |
| Compartilhado | 100 | 300 | 0 | 4,77 ms |

Backlog final zero. Cenários adicionais confirmaram quota de oito pendências
por sessão, timeout ambíguo sem replay e uma gravação efetiva; os 72 excessos
foram recusados antes de publicar. O SDK e o DataStore do worker dono SQLite
abrem o banco localmente (`zapo_store_registry.ts`, `store_redis.ts`), não usam
RPC para cada chave criptográfica. Carga RPC pode disputar CPU/I/O indiretamente;
este ensaio não a exclui como gatilho em produção.

Uma segunda passagem usou `RPC_LAB_CACHE_MODE=shared RPC_LAB_SECONDS=3`, mantendo
o mesmo caminho SQL/cache nos dois modelos, para isolar somente a RPC. Em todas
as quatro taxas houve zero falhas e backlog final zero. A 100 RPC/s, foram 300
operações por modelo: p95 de 215,55 ms no legado e 3,54 ms no compartilhado;
CPU Rabbit de 40,79% e 10,72%, respectivamente, neste laboratório de um vCPU.
Ambos prepararam 60 statements na janela, confirmando o SQL equivalente. O
timeout ambíguo intencional e as 72 recusas de quota continuaram sem replay.

## Falha reproduzida e correção

Quatro testes novos executaram o `WaComms` e a fila limitada reais do SDK, sem
abrir sockets, com payloads sintéticos e gates controlados. Antes do patch:

1. Os 24 frames antigos eram executados mesmo após a troca de sessão; oito já
   estavam ativos e 16 ainda aguardavam na fila.
2. Um recibo de handler antigo era criptografado/enviado pela sessão substituta.
3. Um decode antigo concluído após a troca era roteado como trabalho novo.
4. Um inflate concluído após a troca chamava o handler na conexão substituta.

Os quatro testes ficaram vermelhos antes e verdes depois. O patch carrega
sessão/geração até o handler/recibo, cancela somente trabalho de transporte
descartado e cerca callbacks atrasados de overflow. Teste de 10.000 frames
mantém o limite original 4.096/8 e solicita somente um resume por geração,
em vez de deixar rejeições antigas reiniciarem a conexão substituta.
Handlers já aceitos não sofrem replay pelo patch. Redelivery e deduplicação
continuam necessárias; não há promessa exactly-once.

Também são testados CJS/ESM no Node real, keepalive/background após conclusão
do handler e durante handlers antigos ainda ativos, fechamento natural sem
novo epoch, erros atuais preservados e idempotência/recusa de fonte divergente.
O reset liquida imediatamente os itens ainda não iniciados da fila antiga;
não cria outra fila nem ultrapassa os oito handlers em andamento. Consultas,
keepalive e novos envios não são cercados como respostas ao frame antigo:
apenas ACK/recibo e IQ result/error têm esse vínculo. Um teste adicional mantém
1.000 recibos atuais sem duplicação nem reconexão. O watchdog cobre oscilações curtas,
estabilidade contínua, desconexão manual/inatividade e espaçamento em erro.
O diagnóstico tem allowlist, hash de sessão, limite de frequência compartilhado
com filhos, isolamento entre sessões e proteção contra falha do logger.

A aplicação local do patch foi comparada byte a byte com o resultado de
transformar as quatro fontes pristinas CJS/ESM do cache verificado da Zapo
1.13.0, sem editar esse cache. O guard da imagem também recusa a ausência do
patch em qualquer um desses quatro arquivos.

## Validações locais

Suíte completa: 506 suítes / 5.314 testes aprovados; cinco suítes / 42 testes
opcionais mantiveram seus gates. Cobertura: 74,08% statements, 64,58% branches,
75,77% functions e 76,11% lines, com os thresholds preservados. Build de runtime/
frontend, typecheck, lint e validador documental aprovados. O laboratório Rabbit
e seu volume exclusivamente sintético foram removidos após cada comparação.

## Estado de entrega

O operador autorizou retirar release/tag Git e imagem de aplicação 4.0.48 e
publicar a sucessora integrada **4.0.49**, preservando o histórico. O resultado
da publicação depende dos workflows e manifestos dessa nova tag, não deste
relato de teste local. Não houve deploy ou reconexão em produção pelo agente.
O operador mantém a versão estável enquanto a correção é homologada.
Pendente: um canário autorizado, com coleta dos motivos
primários de decode/handshake/overflow/keepalive. Sem isso não declarar o gatilho
inicial fechado nem todas as sessões de produção corrigidas.
