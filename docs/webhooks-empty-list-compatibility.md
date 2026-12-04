# Webhook vazio persistido como objeto

Em 04/12/2026, a sessao do emitente 244 - Plantao Gelado estava online, mas
POST /v17.0/{phone}/register retornava HTTP 400 ao adicionar o destino ERP.
O cadastro do emitente 1 - ViperTec tinha uma lista valida e foi usado como
referencia, sem copiar suas credenciais ou alterar seus destinos.

## Causa comprovada

O Redis continha `webhooks: {}`. A leitura de configuracao ignorava o valor
que nao era array e mostrava o default sem destino. No setter, o objeto vazio
e truthy: era passado como lista e causava `searchWebhooks.find is not a function`.
O tratamento generico do register e a localizacao escondiam a excecao atras
de HTTP 400 com mensagem generica. Nao era comprovada uma falha de conexao.
O produtor historico exato desse formato nao foi identificado.

## Correcao no checkout

`webhookList` centraliza a validacao no setter existente. Array persistido
continua intacto; ausencia/null e o objeto vazio historico representam lista
vazia. Um objeto persistido com conteudo nao e descartado: recebe conflito
409 `session_webhooks_invalid`, sem gravacao. Patch truthy que nao e lista
recebe 400 `webhooks_invalid`, sem limpar destinos anteriores. Valores vazios
que o setter ja aceitava (null, false, 0, string vazia ou ausencia) conservam
o contrato antigo de lista vazia e a mesma semantica de overrideWebhooks.

Merge, preservacao de destinos alheios, controle otimista, TTL, indices,
notificacao de invalidacao e fences de sessao/storage continuam no setter.
Snapshots novos de historico usam a lista normalizada; historico existente
nao e regravado. Nao ha varredura nem reparo automatico de configuracoes.
O tratamento de objeto vazio e idempotente. Nao muda provider, owner, auth,
metodo de conexao ou mensagens e nao solicita reconnect.

## Compatibilidade com o ViperChat

Foi inspecionado o produtor real em ChatWoot/chatwoot/app/services/whatsapp/
unoapi_webhook_setup_service.rb. A conexao envia uma lista com o destino
default do ViperChat e destinos nao-default ja existentes, sem overrideWebhooks.
A primeira validacao nova recusava null anteriormente aceito: isso foi
corrigido antes de publicar. Nenhum codigo do ViperChat foi alterado.

O setter antigo tambem ignorava IDs novos quando a sessao ja tinha algum
webhook. Isso deixaria de adicionar o default do ViperChat se o ERP tivesse
sido cadastrado primeiro. O merge sem override agora atualiza IDs existentes
e acrescenta IDs novos, preservando destinos que nao constam do patch.
Override explicito continua substituindo a lista, como antes. O teste com
o formato do produtor ViperChat confere os dois destinos, os tokens separados,
provider, metodo de conexao, auth e dono/storage SQLite preservados.

## Validacao e ativacao

Cinco regressoes novas falharam antes; depois passaram. Suite de Redis e
registro: 94 testes aprovados. Configuracao de webhook, atualizacao sem
reconexao, historico e controller do historico: mais 27 aprovados, total 121.
Na revisao de compatibilidade, oito casos de valores vazios e o fluxo
ViperChat falharam antes (dois casos de ausencia ja passavam). Depois do
ajuste, as oito suites focadas passaram com 131 testes no total. Incluem os
contratos de registro, SQLite/mobile, historico e atualizacao sem reconexao.
Jest executou codigo TypeScript real com diagnosticos de tipos ativos e Redis
mockado. Nao foi executada a suite completa, build de pacote, teste em Redis
real descartavel ou testes em producao nesta correcao.
Nao foi executada a aplicacao Rails/ViperChat nem um pareamento real: a
verificacao combina inspecao do produtor Ruby com testes do consumidor real.

Codigo validado no checkout; ativacao geral depende da release. Precisa publicar o
ViperConnect para protecao geral; nao exige release do backend ERP ou Host.

Separadamente, o usuario autorizou ativar o webhook do emitente 244. A
configuracao vazia especifica foi normalizada com CAS de bytes, preservando
TTL e todos os outros campos; nenhuma configuracao de outro emitente foi
copiada ou reparada. O fluxo existente do ERP registrou o destino e confirmou
modo webhook com HTTP 200. URL, token proprio, header e flags foram relidos;
WhatsApp permaneceu online. Nao houve envio de mensagem de teste. Callback
natural de entrega/leitura ainda nao estava observado no fechamento.

Evidencias: C:/Auditoria/WhatsWebhookDiagnostico_20261204T091021380Z.
O relatorio operacional nessa pasta registra tambem limites, efeito de
inicializacao de um modulo durante inspecao e temporarios preservados porque
a revisao automatica rejeitou sua remocao. Credenciais nao sao entregaveis.
