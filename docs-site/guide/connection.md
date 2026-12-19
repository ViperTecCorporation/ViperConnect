# Conectar uma sessão

## Versão do SDK Zapo

A dependência `zapo-js` está fixada em **1.14.0**. A atualização melhora a
preservação da disponibilidade após mudanças de nome, o contexto de mensagens
de grupo, usernames e a recuperação de sessões em solicitações de retry.
Mantém o recebimento de figurinhas com áudio/Lottie e os contratos existentes.
Veja o [contrato do webhook](./webhooks#figurinhas-com-áudio).
Sem override por sessão ou `ZAPO_WEB_VERSION`, a versão Web segue `WA_VERSION`
do SDK instalado (nesta versão, `2.3000.1055156383`). A recuperação Web após
405 continua ativa; Mobile Primary mantém a versão do aparelho. Veja a
[prioridade de versões e reconexão](./concepts#versão-whatsapp-e-reconexão).
O plugin VoIP próprio em `vendor/zapo-voip` permanece inalterado; atualizar o
SDK não implementa automaticamente novos endpoints de grupo ou catálogo.
A opção de reconstrução forçada de sessão Signal disponível no SDK não é
habilitada automaticamente pela aplicação. A manutenção manual por contato está
descrita em [Recuperar criptografia](./contacts#recuperar-criptografia-de-um-contato).

Os stores Redis/SQLite estão em **1.5.0** e preservam o novo campo de tipo de
conta `advAccountType`. SQLite recebe a migração aditiva `0023`, sem substituir
identidades ou apagar sessões. Os patches de geração e liveness foram
revalidados nos formatos CJS/ESM; isso não comprova estabilidade sob toda carga real.
Coexistência Mobile Primary, agendamento/cancelamento de mensagens e mídia de
newsletter são novidades do SDK, mas **não estão expostas pela API ViperConnect**.

Signal PQXDH só ativa quando o servidor autoriza pelas flags `pq_keys_upload`
e `pq_1on1_message_enabled`, com store e runtime ML-KEM compatíveis. **Noise PQ
continua desligado por padrão**: a aplicação não configura `noisePq`. Não é um
toggle público do Manager/ENV. Novas chaves persistentes exigem o backup e
[armazenamento compatíveis](./session-storage#zapo-113-e-chaves-pós-quânticas).
Atualizar o SDK não substitui o plugin VoIP próprio pelas novidades de vídeo
do upstream. Fonte: [Zapo 1.14.0](https://github.com/vinikjkkj/zapo/releases/tag/v1.14.0).

## Recuperação da primeira conexão

Uma falha inicial de transporte reconhecida (por exemplo, timeout de conexão
ou reset de rede) mantém uma única instância gerenciada e agenda nova tentativa
pelo backoff existente, de 1 a 60 segundos. O erro original continua sendo
devolvido aos chamadores iniciais; enquanto aguarda, uma consulta que precisa
do cliente pode receber `503 zapo_startup_recovery_pending`. Isso não confirma
que a conexão já abriu e não reenvia mensagens automaticamente.

Cada tentativa revalida cadastro, configuração, geração e lease. Suspensão,
remoção, troca de provedor/identidade ou desconexão manual cancelam a retomada.
Se uma conta antes pareada perder o auth durante a espera, a recuperação para
com `zapo_startup_recovery_auth_missing`, em vez de iniciar um QR silencioso.
Falhas desconhecidas, de configuração ou criptografia não viram retries de rede.
O ajuste não muda a versão Web, a recuperação 405 ou as flags PQ do SDK.

### Rajadas locais e diagnóstico Redis

A hidratação opcional do cache de grupos usa lotes de até quatro mapeamentos
por execução e cede o event loop entre lotes/grupos. Revalida socket, geração,
store e cancelamento antes de continuar; não altera auth/criptografia nem
reinicia a conexão. Dez execuções podem somar até quarenta gravações simultâneas;
eventos da mesma sessão também podem se sobrepor. Não é uma quota global por
sessão/worker nem um SLA de disco.

O healthcheck Redis mantém intervalo de 15s e limiar de aviso de 200ms, com
apenas um ping em voo. Avisos lentos/falhas acrescentam campos numéricos:
`roundTripMs`, `intervalDelayMs`, `eventLoopWindowMaxMs`,
`eventLoopUtilization` e `processCpuPercent`; telemetria indisponível é omitida.
O histograma local usa resolução de 20ms. As métricas de janela podem incluir
trabalho anterior ao ping e permitem correlação, não separar com exatidão tempo
de servidor, rede e agendamento local. Não há ENV, timeout ou conexão nova.
Um aviso antigo sem essas métricas não comprova que o Redis estava lento.

## 1. Escute o Socket.IO antes do registro

O QR Code e o código de pareamento são eventos assíncronos. Conecte em `/ws`,
assine a sessão e somente depois registre.

```js
import { io } from "socket.io-client";

const phone = "5511999999999";
const socket = io("https://api.exemplo.com", {
  path: "/ws",
  transports: ["websocket"],
  auth: { token: process.env.UNOAPI_AUTH_TOKEN }
});

socket.on("connect", () => {
  socket.emit("subscribe_qr", { phone });
});

socket.on("broadcast", (event) => {
  if (event.phone !== phone || event.type !== "qrcode") return;

  if (event.content.startsWith("data:image")) {
    // QR Code ou imagem legível do código de pareamento.
    document.querySelector("#pairing").src = event.content;
  } else {
    // Código de pareamento puro.
    document.querySelector("#pairing-code").textContent = event.content;
  }
});
```

Evento recebido:

```json
{
  "phone": "5511999999999",
  "type": "qrcode",
  "content": "data:image/png;base64,iVBORw0KGgo...",
  "ts": 1785100000000,
  "cached": false
}
```

## 2. Registre por QR Code

```bash
curl -X POST "https://api.exemplo.com/v15.0/5511999999999/register" \
  -H "Authorization: Bearer $UNOAPI_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "zapo",
    "connectionType": "qrcode",
    "zapoWebClientProfile": "default",
    "autoConnect": true,
    "useRedis": true,
    "sendNewMessages": true,
    "webhooks": [{
      "id": "principal",
      "url": "https://app.exemplo.com/webhooks/whatsapp",
      "token": "segredo-do-webhook",
      "header": "Authorization"
    }]
  }'
```

### Perfil do cliente no QR

Em uma sessão nova por QR, `zapoWebClientProfile` aceita:

- `default`: comportamento atual da Zapo, com UserAgent Web;
- `wa_personal`: exibe **WA Pessoal** no painel e anuncia UserAgent `ANDROID`;
- `wa_business`: exibe **WA Business** e anuncia `SMB_IOS`.

O pessoal preserva Android Tablet e QR `e`. A partir da 4.0.37, o Business
usa iPad (DeviceProps `IPAD`), agente `SMB_IOS`, WebInfo e QR `e` como padrao.
O usuario validou vinculo, mensagens e midia no dev em 14/10/2026, sem o 401
observado com SMB_ANDROID. Isso nao garante todos os aparelhos ou redes.
Versao Web, chaves, historico e porta VoIP 3480 permanecem; nao e Mobile Primary.
Default e pessoal nao mudam. A publicacao nao atualiza a VPS automaticamente.

O perfil e persistido no Redis e reaplicado nos logins, inclusive fora do
contexto assincrono inicial. Perfis pessoal/Business exigem QR, nao codigo de
pareamento. Para trocar um perfil registrado, execute deregister e gere novo
vinculo. Nao remova credenciais de outras sessoes.

## 3. Ou use código de pareamento

### Diagnóstico temporário do perfil Business

Um administrador do servidor pode ativar diagnóstico para **uma única sessão**
Business pelo arquivo `zapo_business_diagnostics.json` ao lado do módulo
compilado `zapo_business_diagnostics.js`, com `phone` (somente dígitos) e
`expiresAt` (ISO UTC, no máximo 30 minutos no futuro). Exige reiniciar o worker;
não altera o perfil pessoal, mas o reinício reconecta suas sessões brevemente.
Por padrão não há diagnóstico. Configuração ausente, inválida ou expirada não
ativa a coleta. Remova o arquivo de ativação ao encerrar o teste.

O log `ZAPO_BUSINESS_DIAGNOSTIC` registra somente enums do registro/login,
etapas de validação da identidade e tipos de nós enviados/recebidos. Não inclui
QR, bytes, chaves, assinaturas, tokens, IDs de mensagens, destinatários ou
conteúdo. Há limite de 200 registros por instância e expiração automática.
Não desativa verificação criptográfica, não reenvia eventos nem modifica o
handshake. Os hooks internos são compatíveis com a Zapo fixada e devem ser
revalidados antes de atualizar a biblioteca. Não substituem validação real.

Registre com `"connectionType": "pairing_code"` e solicite:

```bash
curl -X POST "https://api.exemplo.com/5511999999999/request_code" \
  -H "Authorization: Bearer $UNOAPI_AUTH_TOKEN"
```

O retorno HTTP contém o código. O mesmo fluxo também publica uma representação
legível no evento `broadcast`.

> Para trocar o método de uma sessão já registrada, execute `deregister` e
> registre novamente. O método fica bloqueado durante o pareamento.

## 4. Confirme o estado

```bash
curl -H "Authorization: Bearer $UNOAPI_AUTH_TOKEN" \
  "https://api.exemplo.com/sessions"
```

Considere a sessão pronta para envio somente quando o estado indicar conexão
ativa. Não tente enviar enquanto ela estiver aguardando pareamento.

## Bridge Passkey em workers separados

Quando a Zapo solicitar uma assertion WebAuthn, consulte
`GET /passkey-bridge/pending` ou `GET /passkey-bridge/{bridgeId}/pending`.
Use o `bridge_id` dessa solicitação, nunca o ID de outro pareamento. As rotas
exigem token global, token da própria sessão, token embedded válido ou login
Manager de administrador; conhecer o ID do bridge não concede acesso.

```http
POST /passkey-bridge/{bridgeId}/assertion
Authorization: Bearer SEU_TOKEN
Content-Type: application/json

{"credential_id":"ID_BASE64URL","assertion_json":{"authenticatorData":"RESPOSTA_DO_AUTENTICADOR"}}
```

O processo HTTP encaminha a assertion ao worker dono por RPC interno, tanto
para sessões Redis quanto SQLite. O worker revalida dono, geração, telefone,
bridge ativo e expiração antes de resolver o signer existente. Não cria cliente,
abre banco SQLite no processo web ou conecta uma sessão offline. Uma assertion
de bridge antigo não pode responder a um novo pedido pendente do mesmo número.

`200` com `status=response-sent` confirma somente a entrega da assertion ao
signer. Em `POST /passkey-bridge/{bridgeId}/confirm`, a Zapo informa
`provider_managed_confirmation=true`; isso **não** força `completed`. Somente
o evento `auth_paired` confirma a conclusão. Consulte
`GET /passkey-bridge/{bridgeId}/status`; resultado persistido `completed` pode
ser consultado novamente sem nova ação no aparelho.

O prazo original é definido por `PASSKEY_BRIDGE_TTL_SECONDS` (padrão 120s,
mínimo 30s) e não é renovado ao responder ou confirmar. Atualizações usam CAS
atômico no Redis, preservando a expiração absoluta. Conclusão, cancelamento ou
expiração concorrentes não autorizam sobrescrever o estado ou recriar o bridge.
São até três revalidações locais de metadados, não três envios da assertion.

Erros `404` indicam pedido ausente/expirado; `409`, dono/geração/bridge divergente,
sessão suspensa ou operação não pendente; `502/503`, resultado não confirmado ou
worker/RPC indisponível. Não há retry automático do POST: um timeout pode ocorrer
depois de o signer receber a resposta. Confira o status antes de agir. Testes
sintéticos com processos simulados não comprovam autenticação real no aparelho.
