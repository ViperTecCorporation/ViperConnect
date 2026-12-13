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
- Conferência final às 04:36:39Z: dez online/dez leases, sem outra sessão offline;
  aproximadamente 74 minutos desde o início do worker. Últimos recibos de
  manutenção até 58ms/500 candidatos. Web 420/420 e broker661/661 RPCs concluídas,
  sem rejeições/falhas/timeouts/pendências ou erros SQL/storage nos processos
  atuais. Worker com cerca de275MiB na amostra; carga/RAM não são comparadas a
  outro período como se fossem um benchmark controlado.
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
Sete suítes focadas passaram 68/68. Complemento com imagem Linux atualizada,
usuário UID1000 e bind persistente descartável na raiz Docker padrão: capacidade
SQLite/padrão sqlite confirmados sem as duas ENVs de identidade, com engine
nativa real. O probe de escrita foi removido pelo próprio teste; nenhum banco
real de sessão foi aberto.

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

Releitura final encontrou mais quatro tentativas às 04:23:18Z–04:26:18Z,
também com o texto/hash exatos desse 403 e a mesma cadeia de consulta de
metadata no envio; oito ocorrências no total desde o início do worker.
Não foram quedas de transporte nem erros RPC/SQLite. Não se afirma que são a
mesma operação/grupo, pois nenhum corpo da fila foi lido para estabelecer isso.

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
Linux de testes foi reconstruída dos pins atuais. A extração local levou cerca
de seis minutos, mas concluiu sem reiniciar o Docker ou parar outras stacks.
O canário real é limitado à
sessão DEV já autorizada, um destinatário explícito, um texto e um documento
sintético fixo. Resultado incerto não autoriza repetir envios. Com SDK1.13.0,
stores1.4.0 e o guard V2 conferidos, ficou conectado por 302,890s, com uma
abertura e 29 keepalives bem-sucedidos; texto/documento foram aceitos em
703/789ms e ambos receberam `delivered`. Uma única observação de estado online,
sem reconexão nessa janela. SDK/stores reais, sem bootstrap completo RabbitMQ
nem teste de recepção de conteúdo novo enviado pelo usuário. Flags PQ vieram
desativadas nessa conta; não foram forçadas/desabilitadas pelo teste e não há
homologação nova de interoperabilidade PQ real.

Repetição sintética sobre o compilado final e dependências Linux atuais:
dez ClientZapo/SQLite/SDK reais, perfil Web, trinta rodadas por sessão,
300 envios e 300 recebimentos correlacionados, dez online, zero retorno
prematuro, dez uploads de prekeys PQ e quinze keepalives; 22,651s. Flags PQ
ativas/observadas no peer sintético, mas o peer usa Signal clássico:
`peerPqInteroperability=false`. Sem rede externa, contas reais, bootstrap
completo de worker ou RPC Rabbit real. O relatório não mistura essa prova
com a conta real que recebeu flags PQ desativadas do servidor.

As imagens locais `viperconnect-mobile-lab:dev` e
`viperconnect-mobile-lab-storage-tools:dev` foram atualizadas para SDK1.13.0 e
stores1.4.0; os aliases `pre-4.0.51-20261213` preservam as imagens anteriores.
Somente o compilador DEV foi recriado para alinhar dependências/artefatos.
Worker, Web e broker de contas reais DEV não foram iniciados, evitando ativar
uma sessão compartilhada com produção. ViperChat DEV, Redis e Rabbit existentes
não foram recriados. Isso não é um deploy de produção nem substitui o build CI.

Na atualização manual de produção, conferir a imagem/digest e os módulos
antes de retirar somente os binds dos dois hostpatches desta correção.
Preservar x-base/âncoras, ENVs, dados e outros patches. Não remover diretórios
de rollback, restaurar auth/SQLite ou purgar filas para atualizar código.

## Validação final e publicação

Suíte Windows: 520 suítes/5.572 testes aprovados; instalador Linux separado
8/8 em Docker sem rede,768MiB/1CPU. Depois, um teste aditivo do modo CI sem
publicação foi incluído e a suíte correspondente passou 14/14; não se somam
os treze casos já presentes duas vezes. Os 42 opcionais/5 suítes desativadas
permanecem. TypeScript runtime/frontend, ESLint, grafo Zapo-only, OpenAPI,
Postman e validação documental passaram (69 páginas/181 caminhos/229 operações).

Fonte principal commitada/enviada como `91323d2a`. Validação Linux/VoIP/build
multiarquitetura, sem push de imagem ou movimentação de aliases:
<https://github.com/ViperTecCorporation/ViperConnect/actions/runs/49066737570>.
Validação concluída com sucesso: testes Linux, testes VoIP/source guard e
build integrado amd64/arm64. O job de build levou 28min57s. O modo de validação
não publicou imagens nem moveu aliases; a publicação normal pela tag é etapa
separada e será conferida no registro. Uma execução iniciada não é tratada
como imagem publicada.

CI Linux confirmou 520 suítes/5.567 testes aprovados,42 opcionais preservados.
Contagens por plataforma/comando são registradas separadamente, sem assumir
que listas condicionais sejam idênticas ou somar casos repetidos.

### Publicação e manutenção do teste assíncrono

Primeira referência `v4.0.51`, fonte `8232eeb6`, enviada após a validação acima.
Workflows: aplicação
<https://github.com/ViperTecCorporation/ViperConnect/actions/runs/49069447829>
e documentação
<https://github.com/ViperTecCorporation/ViperConnect/actions/runs/49069447795>.
A documentação concluiu com sucesso e publicou o digest
`sha256:07451b935a0efa09290bcc7033e7cd7764316782670d70981f8d9cb5b32f770a`.

A primeira tentativa da aplicação bloqueou o build por um único teste de IQ
comprimido: aguardava somente dez `setImmediate` antes de exigir resposta.
Entre a validação verde e a tag houve apenas mudanças documentais, não runtime.
Reprodução Linux,768MiB/1CPU/sem rede, ocupando o pool libuv com quatro
`pbkdf2` finitos: o teste original falhou em23ms antes da inflação assíncrona
terminar. Isso não demonstrou perda de prioridade no runtime.

A manutenção do teste aguarda a promessa da query mantendo seu deadline
original5000ms e os oito decrypts de negócio bloqueados. Sob a mesma carga,
positivo249ms e negativo198ms passaram; suíte23/23. Mutante somente em memória
retirando a prioridade fez o positivo falhar em5001ms. Nenhum timeout ou código
de produção foi alterado para obter verde. Houve uma única reexecução do job
falhado no mesmo commit/tag. A correção determinística do harness é commitada
em `mobile-primary` depois da tag; não altera seus fontes/runtime nem a move.
A única reexecução (attempt2) também falhou no mesmo assert dos dez turnos,
sem outro teste falho:519 suítes/5.566 casos aprovados,um caso falho. O build
da aplicação permaneceu bloqueado; **naquela primeira tentativa não existia
imagem de aplicação4.0.51 publicada por esta tarefa**. Não foi criada uma
GitHub Release pública e não houve nova tentativa às cegas, bypass de teste
ou mudança da tag.

A manutenção determinística está no commit `e3ef94f0` do branch; o runtime,
scripts de build, SDK, VoIP, dependências e frontend permanecem idênticos aos
da tag. Para incluir o teste corrigido no workflow da publicação é necessária
uma decisão do operador: autorizar substituir a tag4.0.51 ainda sem imagem da
aplicação (a imagem documental já existe), ou publicar nova versão4.0.52
preservando as referências existentes. A publicação aguardou essa direção.

### Refazimento excepcional autorizado da 4.0.51

Após esse bloqueio, o usuário respondeu explicitamente **"Refaz a 4.0.51"**.
Essa é uma autorização específica para substituir a referência desta versão
e reconstruir aplicação/documentação com o harness corrigido, não uma licença
para sobrescrever outras tags publicadas. Nenhuma imagem da aplicação4.0.51
havia sido publicada e nenhuma GitHub Release pública havia sido criada.

A anotação antiga (`f016d4733f3a9b3f205b01f10dab9f05b8bcfc9f`) e seu commit
efetivo (`8232eeb6ed62b928a5349d00bb94d762a4f6fd10`) são preservados na referência
local `refs/archive/releases/v4.0.51-before-reforge-20261213`. O digest documental
anterior permanece registrado acima e não é apagado. A substituição remota usa
lease explícita contra a anotação antiga, para não sobrescrever uma alteração
concorrente inesperada. Fontes/runtime/SDK/VoIP continuam iguais; a nova tag
inclui a correção determinística do teste e o registro histórico da autorização.

Antes da substituição, a suíte Linux completa com coverage e apenas testes
versionados concluiu com **520 suítes/5.568 testes aprovados**, zero falhas,
5 suítes/42 casos opcionais preservados;263,732s. Docker sem rede,2CPU/2GiB,
fontes/configurações read-only e sem volumes/credenciais de sessões reais.
Uma primeira montagem do harness omitia `.gitattributes` e falhou no teste
estático desse arquivo; a montagem foi corrigida e a suíte inteira repetida,
sem modificar o teste/produto por esse erro de preparação. Contêineres/probes
descartáveis foram removidos automaticamente; o resumo foi preservado aqui.

Nova referência remota conferida: anotação
`9d9b62326dfca02f8469df37b8bdd6b787cf3ec7`, commit efetivo
`85d36ceaec6841ccda607ae9b0ce8adc2439eedd`. Novos workflows: aplicação
<https://github.com/ViperTecCorporation/ViperConnect/actions/runs/49092631024>
e documentação
<https://github.com/ViperTecCorporation/ViperConnect/actions/runs/49092631082>.
O CI da nova aplicação já confirmou 520 suítes/5.568 testes aprovados,
5 suítes/42 casos opcionais preservados, sem falhas; 125,336s.

A documentação concluiu em 4min50s e publicou
`ghcr.io/viperteccorporation/viperconnect-docs:4.0.51`, digest
`sha256:b35ec92ad5a31748f91d1dd5ebc90276593fd7cb1435b31565dddb05c434edef`.
Manifests Linux amd64/arm64 e revisão OCI de ambos conferidos contra o commit
novo. As entradas unknown/unknown são attestations; o digest documental
anterior foi preservado.

A aplicação foi publicada no mesmo commit como
`ghcr.io/viperteccorporation/viperconnect:4.0.51`, digest do índice
`sha256:bb3cb1f5a3961cd79b485d37f62076d8d0ea37a3efe7c3c6f46631d0ba6b8d46`
(ID do pacote 1756572775). Os manifests Linux amd64
`sha256:aee304260ca807716beadafe7534e45f472137e22f175b18b0178b10a229e293`
e arm64
`sha256:66d13bca8ed3522f68a9c1e3fb83e47b4f2eaeb61975882aa73e0f57577530e7`
contêm versão OCI 4.0.51, revisão principal `85d36cea...` e revisão VoIP
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`, conferidas individualmente.

Pull pelo digest e execução independente do checker na imagem amd64 aprovaram:
aplicação 4.0.51, Zapo 1.13.0, ambos stores 1.4.0, VoIP 0.1.76/revisão correta e
dezenove componentes de liveness verificados. Contêiner descartável sem rede,
read-only, 256MiB/1CPU, sem volumes, credenciais ou bootstrap da aplicação;
removido automaticamente. A imagem obtida é um entregável/cache, não foi
implantada. Nenhum serviço ou sessão real foi iniciado.

O novo workflow da aplicação concluiu **success** em 13/12/2026 às 09:58:42Z:
job de testes 3min17s e build integrado 28min51s, sem falhas. A documentação
também concluiu **success**. O aviso do runner sobre actions ainda declaradas
Node20, executadas em Node24, não bloqueou os jobs; não foram trocadas actions
ou dependências durante esta refeitura. O resumo do verificador independente
é uma prova de empacotamento, não substitui as suítes comportamentais nem
homologação prolongada de chamadas/sessões reais.

Logs finais do build confirmam execução real, não apenas uma etapa em cache,
do checker em Linux amd64 (step108) e arm64 (step145): ambos emitiram
`integratedRuntime: verified`, os dezenove componentes e os pins conferidos
acima. A etapa `Validate exact telephony source` terminou com 590 testes VoIP
aprovados, 3 opcionais ignorados e zero falhas/cancelamentos, sobre 593 totais.
Nenhuma anotação `##[error]` no log do build. A extração reteve somente esses
campos/contagens, sem expor logs brutos ou ENVs.

Na atualização manual, não executar os `rollback.sh` dos pacotes antigos:
eles restauram o Compose anterior e são destinados à reversão do hostpatch,
não à atualização de imagem. Retirar somente os binds incorporados, preservando
dados, âncoras, ENVs, outros patches e os pacotes de rollback. Nesta etapa de
publicação não houve SSH nem nova consulta/modificação de produção; as amostras
de produção acima são históricas, não uma conferência live da nova imagem.

GitHub Release criada após essas conferências:
<https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.51>.
Este registro final e as notas com digests são uma atualização documental
pós-tag do branch; não recompilam nem movem novamente a tag/imagens, cuja
fonte efetiva permanece `85d36ceaec6841ccda607ae9b0ce8adc2439eedd`.
