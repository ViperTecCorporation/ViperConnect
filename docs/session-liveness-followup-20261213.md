# Continuação do diagnóstico e imagem integrada 4.0.51

## Escopo e separação de estados

O usuário autorizou investigação, correções/testes DEV e publicação da **4.0.51**,
sem sobrescrever a 4.0.50. Ele próprio fará a atualização de produção. Esta
continuação não recria serviços de produção, não retira binds, não altera
sessões/configurações, não purga nem reprocessa filas.

Produção permanece 4.0.50 com os dois pacotes de código descritos em
[hostpatch e rollback](session-liveness-hostpatch-20261213.md). Novos ajustes de
cache/identidade/telemetria descritos abaixo são fontes DEV até a nova imagem.
Não confundir a observação do hostpatch com homologação de uma imagem ainda
em compilação, nem online com entrega/áudio confirmados.

## Observação somente leitura em produção (UTC)

- Worker iniciado às 03:22:45Z; dez sessões abriram até 03:23:02Z. Às 04:10:11Z
  as dez seguiam online, sem outra sessão offline e com dez leases válidas.
- Na amostra 04:15:11Z, Web 357/357 RPCs e broker 374/374 concluídas, sem
  rejeições, falhas, timeouts ou pendências. SQL/storage sem erro nas métricas
  dos processos atuais. Não usar métricas de contêineres antigos como atuais.
- Havia um único aviso de ping cliente Redis de 9.222ms, às 03:23:11Z, sem
  recorrência na janela consultada. Não há telemetria histórica de event loop
  suficiente para atribuir o pico a CPU, disco ou rede.
- SLOWLOG saneado mostrou SCAN de 33,939ms às 03:22:47Z e 29,402ms às
  03:41:11Z; nenhuma execução de comando de nove segundos nessa amostra.
  `cmdstat_ping` tinha média acumulada de 2,12µs. Isso não mede espera do
  cliente/rede e não isola causalidade do aviso antigo.
- Às 03:55:06Z: zero clientes Redis bloqueados, sem RDB/AOF rewrite em curso,
  cerca de 47,4MiB em `used_memory` (inclui overhead, não é RSS) e pico
  histórico de aproximadamente 1,42GiB. Não somar esse valor ao RSS como RAM
  independente. Nenhum reset de estatísticas/comando de escrita foi executado.

### Filas: limpeza agendada não é envio pendente

Às 03:54:37Z, `unoapi.media` estava vazia, com um consumidor e 8.197 ACKs
acumulados; `unoapi.media.delayed` tinha 42.622 tarefas, zero unacked e zero
consumidores. Sua DLX era `unoapi.broker`, conforme o código de agendamento.
Salvar mídia agenda `{fileName}` por `DATA_TTL * 1000`; o padrão é trinta dias.
Após expirar, a fila ativa executa a remoção no storage. Esses itens não são
42 mil envios WhatsApp atrasados. Zero consumidor na fila de espera é esperado.

`incoming.dead` permaneceu em 777 e `listener.dead` em 53 entre as amostras de
03:46 e 04:00. Quarentena/outros dead também existem. Sem ler corpos ou
reprocessar mensagens, não se afirma causa, idade ou resolução desses itens.
As filas ativas incoming/listener/storage/identity estavam vazias e com
consumidores. A contagem isolada não autoriza purgar tarefas de retenção.

Os testes de mídia/filas passaram 59/59. A política comum de retry continua
60s/até cinco tentativas antes de `.dead`, com confirmação de publicação antes
do ACK. TTLs distintos na mesma fila de limpeza podem limitar a pontualidade
da remoção por head-of-line; não foi demonstrado como gargalo deste runtime.

## Correções adicionais DEV

### Identidade SQLite em upgrades antigos

Relato do operador: clientes precisavam acrescentar nome do servidor/worker,
possivelmente na 4.0.44. A exigência explícita já existia na 4.0.42; os blobs
de roteamento são iguais na 4.0.42/.44/.47/.50 e a guarda .44/.47/.50 também.
Não foi uma ENV nova introduzida na 4.0.50.

Havia uma inconsistência antiga: roteamento/storageOwner assumiam `server_1`
sem `UNOAPI_SERVER_NAME`, mas a capacidade/consumidor SQLite recusavam ausência.
A 4.0.51 alinha a identidade ausente/vazia ao mesmo `server_1`; whitespace e
nomes inválidos continuam inválidos. `UNOAPI_STORAGE_WORKER_ID` segue opcional,
mas, se informado, deve coincidir. Nenhuma identidade é deduzida do banco.

Um descritor persistido `owner=worker_1` exige o worker real `worker_1`:
`server_1` não o assume, renomeia ou abre. Web/broker continuam via RPC; não
ganham acesso local ao arquivo. Volume, permissões, engine, papel do processo,
backend, lease e geração continuam validados. Mount/permissões Linux foram
simulados nos novos testes; nenhum banco real foi migrado por esses ensaios.
Sete suítes focadas passaram 68/68.

### Cache de grupos e ping Redis

Reprodução com ClientZapo mostrou 480 mapeamentos pendentes na hidratação
antiga. A nova implementação usa lotes de quatro por invocação, com yield e
cancelamento por lifecycle. Invocações da mesma sessão podem sobrepor; não é
um teto global por sessão/worker. Preserva PN/LID, metadados e escritas já em
voo. Não toca auth/PQ. Provas e limites em
[startup/grupos](zapo-startup-groups-validation-20261213.md).

O ping mantém 15s/limiar200ms, mas só um pode ficar em voo. Histograma local
de 20ms e campos numéricos de duração, atraso de disparo, event loop e CPU
ajudam a correlacionar a próxima ocorrência. Não há ENV, timeout, comando ou
conexão Redis extra; indisponibilidade de telemetria é omitida. Esses campos
não reconstituem nem comprovam a causa dos 9,2s antigos. Saúde Redis e testes
existentes passaram 61/61.

### Erro 403: contraexemplo impediu uma correção insegura

Os quatro erros de produção vieram de envio em incoming, na consulta de
metadata de grupo. O SDK 1.13 pode lançar o mesmo erro antes da publicação OU
depois de publicar/receber ACK e atualizar participantes por divergência de
phash. Logo, não se pode fabricar `failed` imediato só pelo texto 403.

Um normalizador experimental foi retirado antes da publicação. Duas regressões
com métodos reais do SDK preservam erro original nos caminhos pré/pós-ACK.
Não há nova promessa anti-duplicação para resultados incertos. Tratamento
definitivo exige evidência de fase/aceite por operação e reconciliação; permanece
pendente, sem relaxar criptografia/permissões ou reenviar filas antigas.

## Empacotamento e atualização posterior

O diretório local `_build/voip-service` continha VoIP 0.1.56 e herdava o Git
do pai. Ele foi rejeitado, não alterado/removido e não será fonte da imagem.
O checkout real VoIP está limpo em **0.1.76**, revisão
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`. CI faz seu próprio checkout e
valida raiz Git, SHA, versão e ausência de fontes alteradas/untracked antes do
build. O checker final exige os dezenove módulos de liveness/identidade/cache/
telemetria, Zapo1.13.0, stores1.4.0 e VoIP0.1.76/revisão correta.

Uma preparação do canário DEV foi bloqueada ANTES de conectar/enviar:
`viperconnect-mobile-lab-storage-tools:dev` ainda tinha SDK1.12.0/stores1.3.0 e
1.2.0, incompatíveis com o guard atual. Não se removeu a guarda. Uma imagem
Linux de testes foi reconstruída dos pins atuais. O canário real é limitado à
sessão DEV já autorizada, um destinatário explícito, um texto e um documento
sintético fixo. Resultado incerto não autoriza repetir envios.

Na atualização manual de produção, conferir a imagem/digest e os módulos
antes de retirar somente os binds dos dois hostpatches desta correção.
Preservar x-base/âncoras, ENVs, dados e outros patches. Não remover diretórios
de rollback, restaurar auth/SQLite ou purgar filas para atualizar código.

## Validação final e publicação

Em andamento: suíte completa por plataforma, canário DEV com pins corretos,
build/checagem da imagem integrada e workflows de release/documentação.
Este item será fechado com resultados e referências verificadas, sem chamar
um workflow iniciado de publicação concluída.
