# Startup e grupos: evidência DEV de 13/12/2026

Esta é uma validação de código/testes, sem acesso à VPS, envio real, reinício,
publicação ou alteração de versão/PQ. Complementa a investigação principal em
`session-liveness-hostpatch-20261213.md`; não prova a causa histórica do aviso
de ping Redis de 9.222ms.

## Hidratação opcional de grupos

O `ClientZapo.syncGroupCache` original criava um `Promise.all` para todos os
grupos e outro para todos os participantes. A reprodução com a fachada real,
seis grupos e oitenta participantes por grupo, mediu **480 gravações de
mapeamento simultaneamente pendentes**. O teste que exigia no máximo quatro
falhou antes da correção; depois passou preservando os 480 mapeamentos e as
seis metadatas.

`zapo_group_cache.ts` agora processa grupos sequencialmente e mapeamentos em
lotes de até quatro. Há `setImmediate` entre lotes e entre grupos sem roster.
O limite é por invocação, não um teto global: dez sessões podem executar até
quarenta mapeamentos simultâneos. A lista/roster devolvida pela API oficial
continua existindo em memória; o ajuste limita tarefas pendentes e cede o event
loop, sem prometer streaming do retorno do SDK nem um SLA de disco/Redis.

A fachada revalida socket, geração da conexão, identidade do armazenamento,
objeto do store, estado conectado, admissão de eventos e desconexão manual.
Após um yield ou resultado tardio de consulta, uma execução obsoleta não inicia
novas gravações. Escritas já iniciadas são aguardadas por `allSettled` antes de
propagar um erro; não são canceladas nem repetidas. Credenciais, Signal e PQ
não são tocados. Ordem dos grupos, metadata completa e PN/LID exatos permanecem.

Testes cobrem carga limitada, heartbeat antes de terminar um roster síncrono
de mil membros, preservação dos dados, geração/configuração/store/socket
substituídos, drain, cancelamento manual e erros de consulta/gravação.

## O 403 de envio tem resultado ambíguo

A mensagem exata `group.metadata iq failed (403: forbidden)` corresponde ao
hash SHA256 prefixado `38c59ed87650`. Na Zapo 1.13.0 fixada no checkout, a cadeia
inclui `WaMessageDispatchCoordinator.sendMessage` → `resolveChatEphemeral` →
`resolveEphemeralSettings` → `queryGroupMetadata` → `assertIqResult`. Esse
caminho pode ocorrer antes da publicação quando o cache efêmero está ausente.
A ocorrência recebida do runtime pelo agente principal é de uma tarefa de
envio em `incoming`, não de sincronização inicial de grupos; o texto sozinho
não comprova a fase ou a ausência de entrega.

A revisão adversarial encontrou um segundo caminho no mesmo SDK:
`publishGroupSenderKeyMessage` pode publicar a mensagem, receber um ACK sem
erro e, após divergência de `phash`, solicitar atualização dos participantes.
Essa consulta pode falhar com o **mesmo Error e o mesmo texto 403 após ACK**.
Portanto não é seguro converter o erro em falha terminal somente por contexto
e mensagem. O normalizador experimental `zapo_group_send_error.ts` e seu
import/catch foram retirados antes da publicação; não integram o runtime.

O erro original permanece intacto em `ZapoMessages` e `IncomingJob`, seguindo
a política de fila já existente. Não se fabrica um `SendError`/`failed`
imediato, não se desabilita a configuração efêmera, não se altera o ACK nem se
anuncia garantia nova contra duplicação. As tentativas existentes de um envio
incerto não foram corrigidas por este ajuste de cache: um tratamento futuro
precisa de evidência explícita da fase/aceite por operação e de reconciliação.

As duas regressões usam métodos reais do SDK 1.13.0 e a fachada/job reais,
com stores/transporte/IQ sintéticos. O caso preflight confirma zero publicação;
o caso `publishGroupSenderKeyMessage` confirma uma publicação, um ACK de
`phash` divergente e uma atualização de participantes que lança o mesmo 403.
Ambos exigem preservação do objeto de erro e nenhum webhook terminal fabricado
na primeira tentativa. Isso não é validação de rede/conta WhatsApp real nem
validação visual da bolha ViperChat; o consumidor não foi alterado.

## Execução

- `client_zapo` + `zapo_group_cache`: 148/148, incluindo heartbeat.
- Antes da revisão P1, seis suítes tinham 292/292; esse resultado não autorizou
  publicação do classificador experimental, rejeitado pelo contraexemplo SDK.
- Após retirar a normalização, `zapo_group_send_forbidden` passou 15/15,
  incluindo os dois caminhos reais SDK pré/pós-ACK e preservação do erro.
- O agente principal executa novamente a suíte integrada completa sobre a
  fonte congelada, sem o normalizador de envio.
- TypeScript runtime sem emissão e ESLint passaram na validação anterior;
  `zapo_messages.ts` foi restaurado à política anterior na revisão P1.
- Nenhum temporário, contêiner ou artefato de build foi criado por estes ensaios.

Os números não são somados à suíte histórica como casos todos novos. Testes
de falha esperada podem produzir logs de erro sintéticos; seu resultado é o
status da suíte, não a ausência desses logs.
