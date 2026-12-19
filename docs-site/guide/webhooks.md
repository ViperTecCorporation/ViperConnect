# Webhooks

## Metadados de automação no eco

Envios que incluem o objeto opcional `automation` autenticado na
[API de mensagens](./messages#metadados-de-automação-do-erp) entregam-no dentro
de `message_echoes[]` no destino ViperChat/Chatwoot já configurado. O mesmo
contrato vale para texto, mídias/PDF e interativos/Pix, mesmo quando o adaptador
existente representa Pix simples como texto. Exemplo sintético:

```json
{
  "field": "smb_message_echoes",
  "value": {
    "messaging_product": "whatsapp",
    "message_echoes": [{
      "id": "synthetic-uno-id",
      "provider_message_id": "SYNTHETIC_PROVIDER_ID",
      "from": "14155550101",
      "to": "14155550102",
      "type": "text",
      "text": { "body": "Lembrete sintético" },
      "automation": {
        "source": "vipererp",
        "type": "payment_reminder",
        "reference_id": "synthetic-123456"
      }
    }]
  }
}
```

`id` continua sendo o ID público UnoAPI. `provider_message_id`, quando conhecido,
continua opaco e inalterado, assim como os aliases de citação/reação. Em caixas
parceiras com provedor oficial externo + ViperConnect, o ViperChat deve correlacionar o transporte real
pelos identificadores existentes e mesclar a marcação mesmo se o evento externo
chegar antes. **O webhook nativo do provedor externo não recebe nem devolve esse campo.**
Não fabricar prefixo `wamid.`, substituir IDs, deduplicar por referência ERP ou
inferir que a ausência de `automation` significa mensagem manual. A implementação
dessa interpretação/mesclagem no ViperChat é responsabilidade do consumidor.

O envelope mantém o bloco durante retries/atrasos e retomada do eco. Replays sem
bloco inline consultam a associação persistida por ID/alias, dentro da retenção
da sessão. Falha dessa leitura mantém erro/retry, sem confirmar um eco que perdeu
metadados. Não existe garantia distribuída de exactly-once, nem criação de um
segundo evento somente para a marcação. Outros webhooks, mensagens recebidas e
recibos não ganham o campo. Nenhum conteúdo `automation` é enviado ao WhatsApp.

## Confirmação de envio e cache auxiliar de mídia (Zapo)

Depois de um envio aceito pela Zapo, o worker registra e enfileira o recibo
`sent` **antes** de baixar/copiar a mídia para o cache e publicar o eco. Isso
evita que uma cópia lenta ou indisponível deixe um envio já aceito como
"aguardando confirmação". `sent` não significa `delivered` nem `read`: essas
etapas dependem dos recibos reais do WhatsApp. Um estado entregue/lido/reproduzido já
conhecido não é substituído por `sent` durante a retomada.

A cópia auxiliar usa stream HTTP → storage, sem `arrayBuffer()` do documento
inteiro. Há um prazo próprio de 60 segundos para essa transferência, separado
de `FETCH_TIMEOUT_MS`; não há ENV nova. O S3 mantém os limites internos de
multipart e o agendamento de remoção existentes. Streaming não significa RAM
zero: há buffers HTTP e partes multipart limitadas no storage.

Se falhar o cache, o eco ou o enfileiramento do recibo depois do aceite, o retry
consulta a chave própria persistida (`fromMe=true`) e os IDs da **mesma sessão**:
republica a confirmação e retoma a conclusão sem chamar o envio ao WhatsApp
novamente. O cache já confirmado por metadados é reaproveitado quando corresponde
à sessão, mensagem e MIME; fontes Base64 já preparadas não são baixadas outra vez.
Isso também protege a conclusão Zapo quando `outgoingIdempotency` está desligado.
Falha ao consultar a evidência interrompe a tentativa, sem reenvio às cegas.
Erros explícitos do provider continuam sendo `failed`, nunca `sent` artificial.

Eventos repetidos podem manter o mesmo `id` e `provider_message_id`; o consumidor
deve deduplicar/mesclar por identidade e etapa. Não é uma transação distribuída
exactly-once: a proteção depende da evidência de aceite persistida e retida. As
barreiras existentes de sessão/geração continuam em vigor durante migração e
restore. Não apague essa evidência para forçar um retry nem reutilize IDs para
outro conteúdo. Se os retries acabarem, a conclusão auxiliar pode permanecer
incompleta na fila de falhas, sem transformar um aceite anterior em falha de envio.

Falha de transporte **antes** de haver aceite comprovado mantém a política AMQP
atual (retentativa normal após 60 segundos). Um `ECONNRESET` isolado não identifica
se o reset veio do storage de origem, do WhatsApp ou de um intermediário. O log
`OUTGOING_COMPLETION_FAILED`, com `phase=post_send`, identifica falha auxiliar;
não contém a URL assinada nem o conteúdo da mídia. A correção não repara
automaticamente mensagens antigas e testes DEV não equivalem a deploy.

## Isolamento de entrega e diagnóstico de atraso

O broker roteia entregas ao vivo para 16 filas duráveis fixas
`outgoing.live.0` a `outgoing.live.15`, escolhidas pelo hash da sessão, nunca do
contato. Cada fila consome serialmente. Um limite compartilhado por processo
mantém no máximo `min(16, UNOAPI_QUEUE_OUTGOING_PREFETCH)` entregas HTTP ativas
(padrão quatro), sem multiplicar a concorrência por fila. O roteador global
trabalha com prefetch um e não faz HTTP. Histórico permanece nas filas próprias.
Colisões de hash podem compartilhar uma faixa; não é uma quota estrita por conta
ViperChat nem uma promessa de ordenação global entre processos ou retries.

O envelope, IDs públicos, filtros, credenciais atuais, confirmação de publicação
e orçamento de retries são preservados. Roteamento não conta como tentativa HTTP.
O timeout do consumidor de webhook cancela o sinal HTTP e bloqueia publicações/HTTP tardios
do mesmo contexto. Outros consumidores mantêm sua semântica anterior de timeout,
sem cancelar callbacks duradouros do SDK. Contextos finalizados não contaminam
o horário ou trace de eventos novos. Operações externas sem cancelamento ainda podem
terminar internamente; aceite anterior pelo destinatário não pode ser desfeito.
O transporte continua pelo menos uma vez e o receptor deve deduplicar pelo ID.

Nas entregas AMQP, três headers opcionais permitem diagnóstico sem conteúdo:

- `X-ViperConnect-First-Queued-At`: epoch em milissegundos da primeira publicação,
  preservado durante fanout e retries; não é o horário original do WhatsApp.
- `X-ViperConnect-Queue-Lane`: `live` ou `history`.
- `X-ViperConnect-Trace-Id`: UUID operacional, sem telefone, token ou ID do contato.

Conflito com um header de autenticação configurado mantém a autenticação e omite
a telemetria. O ViperChat só aceita esses dados no webhook UnoAPI autenticado.
Histórico não deve gerar alerta de atraso de atendimento ao vivo. HTTP 200 é
aceite do webhook, não prova de mensagem exibida, áudio reproduzido ou fila vazia.

**Implantação:** atualizar o broker de forma coordenada, preservando filas globais,
histórico, retries e novas faixas. Não subir um broker antigo em paralelo supondo
que ele conhece as faixas. Antes de rollback para imagem antiga, drenar as novas
faixas ou manter um consumidor compatível; não purgar nem republicar os jobs.
Mudanças locais e testes sintéticos não equivalem a deploy ou homologação real.

## Figurinhas com áudio

**Escopo definido em 29/11/2026:** nesta etapa, o suporte é somente para
**receber a figurinha com áudio e disponibilizar os dois componentes no webhook**.
O envio de figurinha com áudio pela API fica fora desta etapa e registrado como
pendência para uma implementação futura. Isso não substitui a validação real de
recebimento nem o suporte de reprodução no consumidor.

A Zapo 1.12.2 reconhece `audioStickerMessage` e `lottieStickerMessage`.
A Uno entrega **uma mensagem `type=sticker`**, nunca uma bolha extra de áudio.
O áudio opcional chega em `sticker.audio`, após download/descriptografia pela
Zapo e persistência no mesmo storage de mídia da sessão (local ou S3):

```json
{
  "id": "UUID_UNOAPI",
  "provider_message_id": "ID_PROVIDER",
  "type": "sticker",
  "sticker": {
    "id": "999123456789/UUID_UNOAPI",
    "mime_type": "image/webp",
    "url": "https://media.example.test/sticker.webp",
    "animated": true,
    "audio": {
      "available": true,
      "id": "999123456789/UUID_UNOAPI-sticker-audio",
      "mime_type": "audio/ogg",
      "url": "https://media.example.test/sticker-audio.ogg",
      "filename": "UUID_UNOAPI-sticker-audio.ogg",
      "file_size": 12345,
      "seconds": 3
    }
  }
}
```

Esse é um item de `value.messages`; ecos próprios preservam o mesmo objeto
em `value.message_echoes`/`field=smb_message_echoes` para ViperChat. As regras
existentes de autenticação, seleção de sessão, filtros de webhook, fila, IDs,
histórico e TTL de mídia continuam. Não exige ENV ou permissão extra. URLs do
S3 são assinadas (sete dias); o ID resolve pelos endpoints de mídia existentes,
enquanto o objeto existir. O ID do áudio é distinto para não sobrescrever a
imagem. Deduplicar **mensagem** por sessão/ID e **arquivos** separadamente por
ID ou hash de cada componente, não apenas pela imagem da figurinha.

Áudio ausente no provider significa campo `audio` ausente. Falha de download,
incluindo tamanho acima de 16 MiB, produz
`audio: {"available":false,"error":"download_failed"}`. Falha ao salvar produz
`storage_failed`; nesses casos não há URL nem bytes parciais no webhook e a
figurinha visual continua. Não há retry/reupload independente automático do
áudio, transcrição ou reprodução automática. `seconds` é opcional; `sha256`
segue `WEBHOOK_INCLUDE_MEDIA_DATA`. Não são expostos media keys, URLs CDN
criptografadas, Base64 nem buffers. Cada componente mantém seu MIME original.
`animated` preserva a marca do provider; `is_lottie=true` exige renderer Lottie
no consumidor e não converte o arquivo em WebP. O adaptador Typebot estrito
omite `audio`, `animated` e `is_lottie`, mantendo a figurinha visual anterior.

**Limite de envio:** `sticker.link`/`base64` continuam enviando a figurinha
visual; não montam uma figurinha com áudio. O SDK novo corrige envelopes raw,
mas sua API tipada não cria o wrapper automaticamente. Não há nesta entrega
um composer HTTP de figurinha+áudio. Reprodução na bolha e cache/dedupe nativo
dependem de suporte no ViperChat. Testes sintéticos cobrem o pipeline local;
isso não comprova recepção de uma figurinha real nem publicação em produção.

Referências: [release 1.12.2](https://github.com/vinikjkkj/zapo/releases/tag/v1.12.2)
e [correção de envelopes](https://github.com/vinikjkkj/zapo/pull/353).

### Pendência futura: envio de figurinha com áudio

- [ ] Implementar o envio combinado pela API: definir e documentar o payload,
  preparar/enviar imagem e áudio no envelope oficial e cobrir IDs, ecos,
  citações/expiração e falhas com testes sintéticos e envio real.

Essa pendência não foi implementada nem está incluída no escopo atual de
recebimento/webhook. Não usar `sticker.audio` recebido no webhook como um
contrato de envio já disponível.

## Horários de entrega e leitura Zapo

Nos recibos Zapo, `statuses[].timestamp` transporta o horário explícito da
ocorrência recebido no atributo `t` do stanza, em segundos Unix. Cada ID de um
lote recebe esse horário. O mapper aceita somente inteiros positivos válidos,
até cinco minutos no futuro; sem horário, ou com valor inválido/milissegundos,
omite o campo. Não substitui por criação da mensagem ou chegada do webhook.

Recibos `sent`, `delivered` e `read` com horário válido podem chegar depois de
um status igual ou mais avançado. São encaminhados sem regredir o estado salvo
da mensagem; callbacks sem horário mantêm a supressão de status repetidos ou
regressivos. O consumidor deve mesclar idempotentemente as ocorrências por
ID/provedor/etapa e preservar a primeira ocorrência válida, pois um recibo com
horário pode ser repetido. Ler não fornece automaticamente o horário de entrega.

Não exige novas permissões ou configurações. Não cria mensagens, reenvia chamadas
nem faz backfill de horários antigos desconhecidos. Requer o worker atualizado;
código/documentação locais não comprovam implantação ou entrega real ao receptor.

## Respostas a status com mídia de contexto

Nas sessões Zapo, uma resposta recebida a um status de imagem ou vídeo publicado
pela própria sessão tenta recuperar a mídia citada antes de entregar o webhook.
O worker reutiliza o storage ou baixa pelo cliente Zapo ativo e persiste a mídia
no storage configurado. Não envia mensagem ao WhatsApp nem modifica o status.
A autoria aceita telefone ou LID. Quando vem LID, a confirmação usa somente o
contato nativo armazenado na própria sessão Zapo: o telefone associado precisa
corresponder ao da sessão. LID desconhecido ou de terceiros não é aceito; falha
de leitura não impede a entrega da resposta. Não consulta o WhatsApp para isso.

O evento original mantém texto, identidade e ID da resposta e recebe
`messages[].context.status`: `id`, `type`, `available`, `caption` e, quando
disponível, `media.url`, `media.mime_type` e `media.file_name`.
Para destinos Chatwoot/ViperChat reconhecidos pelo adapter existente, são feitos
dois POSTs sequenciais, com uma mensagem em cada evento:

1. Imagem/vídeo com legenda “Status publicado por você” e ID sintético estável
   `status-media-<hash>`, específico da sessão, status e contato/conversa.
2. Resposta original com `context.id` e `context.message_id` apontando para
   esse ID sintético. A mídia não cita a resposta e não repete seu texto.

O receptor atual pode usar sua apresentação de respostas/citações, sem mudança
no ViperChat. Outros webhooks recebem somente a resposta enriquecida, sem bolha
sintética. Credenciais, filtros e autenticação de webhook/mídia não mudam.

Retries e novas respostas ao mesmo status no mesmo contato reutilizam o ID da
bolha de contexto; o receptor precisa deduplicar por ID. Um HTTP 2xx confirma
aceitação, não a ordem de processamento de jobs internos no receptor. Falha HTTP
usa o retry normal da entrega, sem gerar novos IDs.

Mídia ausente, expirada ou com falha de recuperação não bloqueia a resposta:
o contexto informa `available=false` e não gera bolha de mídia. Não recupera
visualização única, conteúdo efêmero protegido ou status de terceiros. Depende
do cliente ativo e dos dados ainda disponíveis na citação/store. Não reprocessa
conversas antigas automaticamente. Requer atualização do worker e do adapter
de entrega; código local não significa implantação em produção.

## Cancelamento de entregas pendentes

Remover ou desabilitar um webhook de mensagens na sessão também impede suas
entregas pendentes quando os consumidores atualizados voltarem a processá-las.
Antes do fan-out e do envio ao adapter HTTP/CB, o worker consulta diretamente a
configuração persistida no Redis e valida o ID, a URL efetiva e a habilitação.
Tarefas cujo vínculo não existe mais, foi desabilitado ou mudou de destino
terminam normalmente com ACK, sem HTTP, nova tentativa ou envio à fila de falhas.
Uma troca de URL não redireciona eventos antigos para o novo endereço.

Para um vínculo ainda válido, são usados os tokens, timeouts e filtros atuais.
Novos destinos não são adicionados retroativamente ao fan-out já enfileirado.
Uma lista explícita `webhooks: []` não reativa o webhook padrão do ambiente;
sessões legadas sem a propriedade continuam herdando a configuração do ambiente.

A regra cobre as filas de mensagens novas e de histórico e seus retries. A
transcrição revalida também `sendTranscribeAudio`, antes de baixar/processar o
áudio e após o processamento, antes de publicar o resultado. Falha de leitura
do Redis é erro para retry, nunca evidência de remoção. Os logs de descarte
contêm sessão, ID e motivo classificado, sem URL, token ou conteúdo da mensagem.

Limites: não cancela uma requisição HTTP ou processamento de IA já iniciados,
não elimina registros já presentes em filas de falhas/quarentena e não muda o
contrato separado de webhooks de sessão ou do serviço VoIP. Não distingue uma
remoção seguida de recriação com o mesmo ID e URL antes da próxima leitura.
Não há nova rota ou permissão; publicar o código não atualiza a VPS.

Para recuperar configurações anteriores após recriar uma sessão, consulte
[Histórico e restauração de webhooks](/guide/webhook-history). A restauração é manual
e não interfere na conexão ou reconexão.

O ViperConnect envia payloads no formato `object → entry → changes → value`.
Responda HTTP `2xx` rapidamente e processe o evento de forma idempotente.

Eventos de conexão usam um contrato separado: [Webhooks de sessões](./session-webhooks).

## Mensagem encaminhada

Quando a mensagem atual recebida pela Zapo traz `contextInfo.isForwarded=true`,
o ViperConnect entrega `context.forwarded=true` em
`entry[].changes[].value.messages[]`. Exemplo parcial da mensagem:

```json
{
  "type": "text",
  "text": { "body": "Mensagem recebida" },
  "context": { "forwarded": true }
}
```

A alteração é aditiva e automática, sem configuração ou permissão adicional às
do webhook existente. Texto, mídia, grupos e wrappers normalizados usam a mesma
regra. Mensagens de histórico/replay que passem pelo conversor preservam a marca
quando ela estiver disponível no conteúdo armazenado. Não é feita consulta ao
WhatsApp para preencher metadados ausentes nem correção retroativa de webhooks.

- O campo só é emitido como booleano `true`; não envie `false` por ausência de
  metadados. Ausência significa **sem marca disponível**, não prova de autoria.
- `context` pode conter apenas `forwarded`, sem `id` ou `message_id`.
- Uma resposta citada mantém `context.id`, `message_id` e, quando aplicável,
  `provider_message_id`. A marca da mensagem citada não passa para a resposta.
- Status de entrega não recebem esse contexto. A mudança não transforma um
  envio comum em encaminhamento nem adiciona prefixo ao texto.
- `forwardingScore` e `frequently_forwarded` **não são emitidos neste contrato**.
  Não inferir contagem, autor original, cadeia de conversas ou o selo de
  “encaminhada muitas vezes”.

Contrato e caminhos para o receptor ViperChat no repositório:
`docs/WEBHOOK_FORWARDED_CONTRACT.md`.

## ID original do transporte

No runtime Zapo, `provider_message_id` é um campo **opcional e aditivo** para
correlação. `messages[].id`, `message_echoes[].id`, `statuses[].id`, os IDs de
referência, os IDs de mídia e as respostas da API continuam iguais. Não use esse
campo no lugar do ID UnoAPI para enviar, citar, editar ou excluir mensagens.

**Typebot:** quando o webhook estiver marcado como Typebot, esse campo não é
entregue, inclusive em contexto, reação e status. A remoção é feita somente na
cópia daquele destinatário; ViperChat e outros webhooks preservam os metadados.
Os filtros atuais de eventos para Typebot continuam iguais.

| Objeto | Significado de `provider_message_id` |
| --- | --- |
| `value.messages[]` / `value.message_echoes[]` | ID original da mensagem/evento |
| `value.statuses[]` | ID original da mensagem cujo status mudou |
| `message.context` | ID original da mensagem citada ou editada |
| `message.reaction` | ID original da mensagem que recebeu a reação |

Na exclusão, o contrato atual é `statuses[].status: "deleted"`: tanto `id`
quanto o novo campo identificam a **mensagem excluída**, não o evento de exclusão.
Na edição, `messages[].id` identifica o evento e `context` identifica o alvo.

```json
{
  "id": "UUID_UNOAPI_DO_EVENTO",
  "provider_message_id": "ID_PROTOCOLO_DO_EVENTO",
  "type": "text",
  "message_type": "message_edit",
  "text": { "body": "Texto corrigido" },
  "context": {
    "id": "UUID_UNOAPI_ORIGINAL",
    "message_id": "UUID_UNOAPI_ORIGINAL",
    "provider_message_id": "ID_PROTOCOLO_ORIGINAL"
  }
}
```

Trate o valor como string opaca, sem truncar, converter caixa ou adicionar prefixos
como `wamid`. A correlação entre transportes ainda precisa de validação em produção.
O campo é capturado antes da conversão para UUID, acompanha a publicação normal
do webhook e seus retries, sem mudar filas, filtros ou regras de envio.
É omitido quando não há ID original comprovado (inclusive avisos sintéticos de
chamada, falhas antes da confirmação e eventos antigos). Eventos já entregues não
são reenviados; consumidores devem aceitar payloads sem esse campo.
No envio por API, a confirmação do provider ocorre no worker: o ID adicional chega
pelo echo/status correspondente, não pela resposta de enfileiramento da API.

## Mídia de visualização única

O recebimento de imagem, vídeo ou áudio de visualização única inclui
`message_type: "view_once"` no próprio objeto de `value.messages[]`.
`type` continua `image`, `video` ou `audio`; o ID UnoAPI e o objeto da mídia
permanecem iguais. É uma extensão ViperConnect, não um evento de edição nem
um novo evento posterior. Não adiciona `context` ou `edit_timestamp`; contexto
de resposta já existente é preservado.

O marcador vem do payload original (`imageMessage.viewOnce`, equivalentes de
vídeo/áudio, ou wrappers `viewOnceMessage`, `viewOnceMessageV2` e
`viewOnceMessageV2Extension`) e é preservado ao desembrulhar. Não há consulta
adicional ao Redis, download extra ou reenvio. Mensagens comuns, citações de
visualização única e mensagens apenas temporárias não recebem esse marcador.
Mídia indisponível mantém o fallback existente; este campo não recupera conteúdo.

```json
{
  "id": "ID_UNOAPI_DA_MENSAGEM",
  "from": "5566996269251",
  "timestamp": "1790672409",
  "type": "image",
  "message_type": "view_once",
  "image": {
    "id": "5566936183915/ID_UNOAPI_DA_MENSAGEM",
    "mime_type": "image/jpeg",
    "url": "https://example.test/media.jpg"
  }
}
```

No ViperChat, persistir o marcador junto à mensagem/anexo e informar
“Você recebeu uma mensagem de visualização única”. Deduplicar pelo ID normal;
não tratar como edição ou aguardar atualização posterior. O marcador não
impõe acesso único: a política atual de armazenamento e URLs não é alterada.
Evitar prévia automática até a aplicação definir sua política de visualização.
Webhooks antigos já entregues não são reenviados automaticamente.

## Eco de edição enviada

Ao editar pela API (`type: "message_edit"`), o eco enviado após sucesso usa
`type: "text"`, `text.body` com o texto corrigido e
`message_type: "message_edit"`. `context.message_id` e `context.id` apontam
para o ID UnoAPI original; `id` continua sendo o ID do evento de edição.
`edit_timestamp` informa o horário de processamento em milissegundos.

O ViperChat recebe esse objeto em `value.message_echoes`, no campo
`smb_message_echoes`; destinos comuns o recebem em `value.messages`.
Isso permite atualizar e marcar o original como editado, sem criar outra
mensagem. A configuração `sendNewMessages` continua controlando esses ecos.
Eventos antigos já enfileirados no consumidor não são reparados automaticamente.

## Blacklist e isolamento de histórico

`POST /{phone}/blacklist/{webhook_id}` aceita telefone, `@s.whatsapp.net`, `@lid`
e grupo `@g.us`. `ttl` é em **segundos**: positivo expira, negativo persiste,
zero ou omitido remove. Telefone e LID equivalem quando vinculados no store da
mesma sessão; grupos não se confundem com seus participantes. Sem vínculo conhecido,
só a identidade informada pode ser tratada. Chaves antigas continuam válidas,
consultadas nos eventos novos, sem recadastro. A resposta confirma enfileiramento
em instalações AMQP; mensagens já entregues não podem ser desfeitas.

Histórico usa filas próprias de processamento, webhook e transcrição, com dois
consumidores por processo/etapa. Filtros e payloads não mudam; mensagens novas
podem ultrapassar histórico. Recursos como CPU, rede e Redis continuam compartilhados.
Publicações AMQP aguardam confirmação antes do ACK de consumo; isso não significa
entrega exatamente uma vez, nem confirmação do destinatário WhatsApp. Uma confirmação
perdida pode causar repetição. Áudio e comandos VoIP não usam esse caminho de publicação.

## Mensagem de texto recebida

```json
{
  "object": "whatsapp_business_account",
  "entry": [{
    "id": "5511999999999",
    "changes": [{
      "field": "messages",
      "value": {
        "messaging_product": "whatsapp",
        "metadata": {
          "display_phone_number": "5511999999999",
          "phone_number_id": "5511999999999"
        },
        "contacts": [{
          "profile": {"name": "Maria"},
          "wa_id": "5511912008012",
          "user_id": "273877414502425@lid"
        }],
        "messages": [{
          "from": "5511912008012",
          "from_user_id": "273877414502425@lid",
          "id": "wamid.HBgMNTUxMTkxMjAwODAxMhUCABIY...",
          "timestamp": "1785100000",
          "type": "text",
          "text": {"body": "Olá"}
        }],
        "statuses": []
      }
    }]
  }]
}
```

`user_id` é a identidade estável quando presente. Telefone e nome são
metadados complementares.

## Resposta de botão

```json
{
  "type": "interactive",
  "interactive": {
    "type": "button_reply",
    "button_reply": {"id": "continuar", "title": "Continuar"}
  },
  "context": {"id": "ID_DA_MENSAGEM_INTERATIVA"}
}
```

## Resposta de lista

```json
{
  "type": "interactive",
  "interactive": {
    "type": "list_reply",
    "list_reply": {"id": "pro", "title": "Profissional", "description": "Plano completo"}
  }
}
```

## Status de entrega

```json
{
  "statuses": [{
    "id": "wamid.HBgMNTUxMTkxMjAwODAxMhUCABIY...",
    "status": "delivered",
    "timestamp": "1785100004",
    "recipient_id": "5511912008012"
  }],
  "messages": []
}
```

Estados usuais: `sent`, `delivered`, `read`, `played` e `failed`.

## Falha

`statuses[].status=failed` informa uma falha de envio de mensagem, não uma
falha ao aplicar um status/recibo solicitado pela aplicação. Erros dessas
atualizações permanecem observáveis na fila/logs, sem gerar um webhook `failed`
para a mensagem original, mesmo na última tentativa. A aceitação HTTP da
operação assíncrona não confirma que o status foi aplicado.

Notas privadas e bolhas/artefatos de chamadas são eventos internos do receptor:
não envie IDs como `voip-call:382` para a rota de mensagens como status WhatsApp.
O validador de IDs do storage permanece ativo. A correção do emissor desses
status no ViperChat exige atualização separada de seu backend; atualizar apenas
o ViperConnect não limpa erros já gravados em bolhas existentes.

```json
{
  "statuses": [{
    "id": "ID_DA_MENSAGEM",
    "status": "failed",
    "recipient_id": "5511912008012",
    "errors": [{
      "code": 131000,
      "title": "Falha ao enviar",
      "message": "Descrição normalizada do erro"
    }]
  }]
}
```

## Mensagem indisponível

Quando o conteúdo original não pode ser recuperado, o webhook entrega uma
mensagem de texto explícita:

```json
{"type":"text","text":{"body":"Mensagem indisponível nesta integração. Confira o aparelho."}}
```

## Segurança e entrega

### Consultas de identidade durante sincronização

No backend SQLite, as consultas locais rápidas necessárias à entrega (incluindo
a resolução PN/LID para a blacklist) usam uma fila interna por worker,
`unoapi.session-storage.<owner>.identity`, com prefetch 1. Preparação de mídia,
consultas de listagem e todas as mutações permanecem na fila serial original.
A fila exclusiva recusa operações fora da lista de leituras permitidas e mantém
as verificações de owner, geração, prazo de leitura e migração/restauração.
Não há fallback para liberar uma entrega quando a blacklist não pode ser consultada.

Buscas equivalentes por telefone são deduplicadas somente dentro da resolução
atual. Não existe cache de bloqueio/ausência entre eventos: alterações de outra
réplica continuam sendo observadas. Nenhuma identidade é inferida dos dígitos do LID.

Atualize primeiro os workers de storage e confira o consumidor da fila `.identity`;
depois atualize broker e HTTP. Não remova consumidores antigos durante a drenagem.
Rollback de produtores pode voltar à fila original, mas mantenha o consumidor
novo até a fila `.identity` não ter mensagens prontas ou em andamento. Não purgue
nem mova jobs. Não muda o contrato HTTP, os IDs ou o orçamento de retries.
O isolamento não resolve falhas S3 de assinatura nem comprova exibição no aparelho.

As leituras locais de metadata `data.loadMediaPayload` e `data.getImageUrl`
também usam a fila rápida, inclusive no serviço HTTP. Isso não inclui preparar,
baixar ou enviar mídia, nem consultas de grupo que possam acessar a rede ou
gravar cache; essas operações continuam na fila original.

Na entrega ao ViperChat/Chatwoot, uma mensagem image/audio/video/document/sticker
precisa conter o objeto de mídia e seu `id` não vazio. Um evento incompleto
falha antes do POST com `webhook_media_payload_incomplete`; não é convertido
em texto nem aceito como entrega concluída. A fila conserva o orçamento normal
de tentativas, sem replay adicional. Placeholders view-once e falha do áudio
opcional de figurinha não exigem download nem uma segunda mensagem. Essa guarda
valida o contrato; não comprova disponibilidade do arquivo no bucket.

O enriquecimento auxiliar de cache de contatos não aguarda mais na entrega HTTP.
Ele executa serialmente em uma fila local de no máximo 16 tarefas, retendo só
identificadores e nomes necessários ao cache, nunca o payload completo de mídia.
Em saturação ou reinício, essa atualização derivada pode ser dispensada; mensagens,
recibos, decisões de blacklist e dados canônicos não usam essa fila. A verificação
de bloqueio continua obrigatória e falhas HTTP continuam retornando normalmente.
Não há replay ou retry de mensagem por falha desse cache opcional.

- Use HTTPS e valide o token no cabeçalho configurado.
- Retorne `2xx` antes de executar tarefas demoradas.
- Deduplicate por `messages[].id` ou `statuses[].id`.
- Com `WEBHOOK_ASYNC_MODE=amqp`, falhas transitórias permanecem na fila.
- Configure circuit breaker e timeout abaixo do timeout global do consumidor.

<!--@include: ../../docs/AUDIO_TRANSCRIPTION.md-->

<!--@include: ../../docs/REPLY_WARNINGS.md-->
