# Telefonia Zapo

## Numeração de ramais por empresa

### Entrada e saída independentes em cada grupo

Ao editar **Grupo de ramais**, cada membro tem **Receber entrada do grupo** e
**Usar linhas na saída**. As mesmas opções aparecem ao editar o ramal, por grupo.
Os dois controles começam ligados em vínculos legados. Desligar entrada deixa o
ramal no grupo para realizar saídas sem tocar automaticamente por aquele vínculo.
Desligar saída impede usar as linhas concedidas pelo grupo, inclusive por prefixo
manual. Se outro grupo conceder acesso, essa outra permissão continua válida.
Selecionar a linha explicitamente pela API com o ramal informado também não
contorna uma concessão de saída desativada. Chamadas administrativas sem ramal
mantêm a autorização própria por token e linha; não são chamadas de um membro.

O peso/ordem continua positivo e só ordena os vínculos habilitados para entrada.
Um ramal pode estar em Atendimento e Suporte com permissões diferentes. Mesmo
com ambos os controles desligados, pode realizar/receber chamadas internas e
receber transferências explícitas de ramais da **mesma empresa**, sem precisar
compartilhar grupo ou acesso à linha original. Transferir não concede permissão
de saída por essa linha. SIP/UDP e SIP/WebRTC usam a mesma política.

Uma exceção direta cadastrada na linha continua independente do toque do grupo;
remova essa exceção se não quiser o toque automático por nenhum caminho. Se o
último destino avançado elegível for removido/desativado, permanece a proteção
existente que reativa o atendimento básico da sessão automática.

A empresa é a barreira obrigatória: grupos, linhas, ramais e transferências de
outra empresa não são destinos autorizados. O backend também revalida a empresa
em vínculos inconsistentes, sem confiar apenas na seleção do painel.

API: `extensions[].extensionGroupPermissions[groupId] = { inbound, outbound }` é
a representação persistida. No PUT de grupo, `extensionPermissions[extensionId]`
atualiza o mesmo vínculo. Campos/chaves omitidos preservam valores; envie `true`
explicitamente para reativar. Ao remover o membro, suas permissões são removidas.
Valores devem ser booleanos e as chaves devem corresponder a membros selecionados;
HTTP 400: `invalid_extension_group_permissions` ou
`extension_group_permission_membership_required`. Autorização do console por
token/empresa não muda. Ramais automáticos continuam gerenciados pela sessão.

O campo `dialNumber` é o número discado dentro da empresa. Duas empresas podem
ter `1001`; na mesma empresa a repetição é bloqueada, inclusive em ramais
desabilitados. `username` continua sendo a identidade SIP única em toda a central.
Na criação pelo painel, informe o número e deixe o usuário SIP vazio para geração
automática. Consulte **Credenciais** para configurar o telefone ou aplicativo.
Ramais existentes sem `dialNumber` continuam usando seu `username` como número,
sem troca automática de senha, ID ou registro SIP.

SIP/UDP e SIP/WebRTC resolvem chamadas internas e transferências `REFER` na
empresa da origem autenticada, não na primeira ocorrência global do número.
Não há discagem entre empresas nem seleção de empresa por um campo livre do
cliente. Chamadas WhatsApp, grupos, gravações e webhooks continuam vinculados aos
IDs e usuários técnicos existentes. A integração ViperChat deve continuar usando
as credenciais fornecidas; o webhook `extension` não passa a ser o número curto.

Nas APIs administrativas, `extensionId` e `targetExtensionId` continuam sendo IDs
estáveis. Não use um número curto duplicado nesses parâmetros. O cadastro exige
um `username` ou `dialNumber` na criação e senha inicial. Erros HTTP 400:
`extension_username_already_exists`, `extension_dial_number_already_exists`,
`extension_username_must_be_numeric`, `extension_dial_number_must_be_numeric`.
O número também não pode colidir com um alias técnico de outro ramal da mesma
empresa. Alocação concorrente passa pela fila de configuração existente.

Limites: isto não adiciona domínios SIP por empresa nem altera o motor de áudio.
Para rollback de código antigo, primeiro remova a numeração curta diferente do
usuário SIP dos ramais novos; o código antigo ignora esse campo e discará apenas
pelo usuário técnico. Não é necessário reprovisionar ramais legados.

O ViperConnect mantém a única sessão Zapo e conecta o worker responsável ao
serviço de telefonia por `WS /v1/bridge/zapo`. O serviço VoIP não cria outro QR,
repositório de credenciais ou socket de sessão. Se ele ficar offline, as
mensagens continuam funcionando e a telefonia aparece como indisponível.

## Configuração da Uno

```bash
VOIP_SERVICE_URL=http://host.docker.internal:3097
VOIP_BRIDGE_URL=wss://voip.seudominio.com.br/v1/bridge/zapo
VOIP_SERVICE_TOKEN=gere-um-token-longo
VOIP_MAX_CONCURRENT_CALLS=2
```

No Compose público, declare `VOIP_BRIDGE_URL` explicitamente com `wss://` e
configure o proxy para aceitar WebSocket em `/v1/bridge/zapo`. Em uma rede
local sem TLS ela pode ser omitida; nesse caso a Uno deriva
`ws://host.docker.internal:3097/v1/bridge/zapo` de `VOIP_SERVICE_URL`.

## Configuração do serviço VoIP

```bash
PORT=3097
VOIP_SERVICE_TOKEN=gere-um-token-longo
VOIP_BRIDGE_TOKEN=gere-um-token-longo
VOIP_MAX_CONCURRENT_CALLS=2
```

O valor de `VOIP_BRIDGE_TOKEN` deve ser igual ao `VOIP_SERVICE_TOKEN` usado pela
Uno. O token nunca é enviado ao navegador.

## Docker e rede

No Docker Compose standalone, o serviço VoIP usa `network_mode: host` para SIP,
RTP e WebRTC, enquanto Uno, Valkey e RabbitMQ permanecem em bridge. O worker
Uno acessa o host por:

```yaml
extra_hosts:
  - "host.docker.internal:host-gateway"
environment:
  VOIP_SERVICE_URL: http://host.docker.internal:3097
  VOIP_BRIDGE_URL: wss://voip.seudominio.com.br/v1/bridge/zapo
  VOIP_SERVICE_TOKEN: gere-um-token-longo
  VOIP_MAX_CONCURRENT_CALLS: "2"
```

Para executar a telefonia fora de container com pacote `.deb` e `systemd`, veja
[Telefonia em Linux nativo](/guide/install-voip-native-linux).

SIP, RTP, WebRTC e o proxy de mídia suportam IPv4 e IPv6 em paralelo a partir
da telefonia `v0.1.61` e da imagem unificada `v4.0.15`. A configuração pública
por família, Coturn e os testes de aceite estão em
[VoIP dual-stack IPv4 e IPv6](/guide/voip-ipv6).

## Chamadas e transferências entre ramais

O coordenador interno incluído no VoIP 0.1.73/ViperConnect 4.0.45 conecta ramais manuais habilitados
da mesma empresa habilitada: **SIP/UDP ↔ WebRTC/Web/nativo**, além dos pares
SIP ↔ SIP e WebRTC ↔ WebRTC. Não exige linha WhatsApp. Ramais automáticos Zapo
mantêm seu fluxo externo; autenticação, registro e conectividade de mídia
continuam necessários. SIP/UDP usa PCMU/PCMA mono de 8 kHz; WebRTC mantém
ICE/DTLS-SRTP e Opus. A ponte converte por PCM mono de 48 kHz, sem encaminhar
o SDP privado de uma ponta para a outra. Primeira resposta válida vence entre
os registros dos dois gateways; somente esse par conecta áudio.

Transferência cega funciona por REFER do cliente e pela rota administrativa
`POST /admin/voip/console/calls/{callId}/transfer`:

```json
{"targetExtensionId":"1020","requestedByExtensionId":"1001"}
```

`requestedByExtensionId` é opcional e escolhe o participante substituído;
omitido em chamada interna, substitui o lado que atendeu, ou seu sucessor.
Use o Call-ID SIP original, não o ID de histórico `internal:{callId}`.
HTTP 200 indica início, não atendimento confirmado. O par original permanece
até o destino aceitar. Falha/rejeição/timeout preserva a ligação original;
no REFER, NOTIFY final antecede o BYE. Espera SIP e transferência com consulta
seguem as regras específicas abaixo; não há conferência. O toque padrão é 30 segundos;
native wake usa a configuração existente da empresa, limitada a 5–60 segundos,
sem renovar o prazo após REGISTER. Wake e recuperação dependem das integrações
e clientes compatíveis já existentes; não são habilitados apenas pelo registro.

A gravação interna segue a configuração global em **Telefonia → Chamadas e
gravações** (`GET/PUT /admin/voip/console/recording/settings`). Desativada,
não cria arquivo; ativada, grava o par escolhido em uma única gravação através
das transferências, com o histórico de participantes. Formato, disco/S3,
retenção e player permanecem os mesmos. Não há envio automático para
Chatwoot/IA por linha numa chamada sem linha WhatsApp.
O tap usa PCM de 16 kHz, silêncio para uma ponta ausente e dois buffers de
500 ms (~64 KB somados); esse valor não inclui codecs, writer nem RAM total.
Falha na gravação não deve derrubar a voz.

Para receber a gravação interna no ViperChat, use a integração **por empresa**
com webhook habilitado e artefatos no modo `webhook`. A gravação pronta gera
`call.artifacts.updated`, com `direction=internal`; o ViperChat busca o áudio
pela rota autenticada do registro e o mantém na telefonia/histórico. Não cria
conversa ou bolha WhatsApp para ramais. O modo legado por linha não substitui
essa configuração para uma chamada sem linha WhatsApp. Depende também do
consumidor ViperChat atualizado e das permissões da empresa.

Com o áudio finalizado e recebido, o administrador pode ouvi-lo e baixá-lo em
**Telefonia → Chamadas e gravações** na central e no **relatório de telefonia**
do ViperChat, abrindo os artefatos da chamada. O relatório do ViperChat exige
administrador da conta e obtém o arquivo por uma rota autenticada; não expõe
URL pública do storage. O arquivo da central segue sua retenção configurada;
a cópia recebida no ViperChat usa o armazenamento do próprio ViperChat.
Disponibilidade de webhook não comprova entrega: após atualizar, valide uma
chamada interna encerrada, o áudio nos dois painéis e o download administrativo.

O bootstrap expõe `router.internalCalls` para bloquear restore/reinício com
chamadas internas, inclusive sem registro momentâneo. Testes sintéticos e WAV
passaram; o ensaio opcional com RTP/Opus reais verificou áudio, mas falhou no
encerramento do addon nativo, também reproduzido no teste anterior. Não é
validação integral desse ensaio. A homologação física SIP/Web/nativos e
NAT/TURN permanece necessária. Código/teste local não significa aplicação
ou publicação em produção; nenhum aplicativo foi modificado nesta entrega.

## Compatibilidade SIP/WebRTC e reconexão

O tratamento de reconexão não substitui SIP/WebRTC por um protocolo fechado.
O ViperChat usa SIP.js no navegador e o motor SIP nativo nos aplicativos com
capacidade e cadastro nativos habilitados. Registro, chamadas de entrada/saída
e áudio continuam usando os protocolos negociados com a central.

Para esses clientes, a central precisa oferecer SIP sobre **WSS**, certificado
TLS confiável, autenticação, mídia **ICE/DTLS-SRTP** e codecs compatíveis.
Configure STUN/TURN e as portas de mídia conforme a topologia. Disponibilizar
somente SIP/UDP não atende esse caminho WebRTC. O Asterisk pode oferecer essa
base, mas compatibilidade de protocolo não equivale a homologação de qualquer
versão ou configuração: veja a [configuração WebRTC oficial do Asterisk](https://docs.asterisk.org/Configuration/WebRTC/Configuring-Asterisk-for-WebRTC-Clients/).

| Recurso | Central SIP/WebRTC compatível | Nosso VoIP + aplicativos nativos compatíveis |
| --- | --- | --- |
| Registro, chamadas e áudio básicos | Dependem de configuração, autenticação, codecs e conectividade compatíveis | Preservam os protocolos básicos; não exigem o contrato de recuperação |
| Recuperar a mesma chamada ao trocar Wi-Fi/4G | Não há garantia; depende do cliente e da central | Retenção e retomada autenticada por até 60 segundos |
| Avisar que o parceiro está reconectando | Não é consequência automática de SIP, ICE ou REGISTER | INFO específico para indicador/bipe na ponta nativa compatível |
| Receber com o app suspenso ou tela bloqueada | Registrar um ramal não habilita push sozinho | Exige também cadastro do aparelho, ofertas e integração APNs/FCM do ViperChat |

### O que depende da nossa integração

A retomada usa `X-ViperChat-Recovery`, prova privada por instância do motor,
além da autenticação do ramal. O serviço preserva o mesmo diálogo por uma
janela absoluta de até 60 segundos; novas tentativas não renovam o prazo.
BYE explícito e revogação continuam encerrando imediatamente. O retorno exige
renegociação e RTP seguro novo nos dois sentidos, não somente REGISTER.

Para os diálogos nativos pareados, a ponta saudável recebe SIP INFO com
`Content-Type: application/vnd.viperchat.recovery+json` e corpo
`{"version":1,"reconnecting":true}` ou `{"version":1,"reconnecting":false}`.
O aplicativo atualizado gera
o aviso local, sem enviá-lo ao microfone/RTP e sem reiniciar o ICE da ponta
saudável. Isso não é um webhook HTTP nem uma opção nova de configuração.

Uma central Asterisk padrão não implementa automaticamente esse contrato.
Adaptá-la é tecnicamente possível, mas não foi implementado nem homologado
nesta entrega. Sem integração compatível, a chamada pode cair na mudança de
rede e o parceiro pode ficar sem aviso. Clientes sem opt-in no nosso serviço
mantêm o comportamento anterior; não recebem retenção de 60 segundos por padrão.

**O quadro de recuperação avançada se refere ao motor nativo Android/iOS.**
O Web/PWA mantém o cliente SIP.js: mostrar “Reconectando” ou recuperar o registro
não comprova o mesmo tratamento de chamada ativa nem o bipe nativo no navegador.
Atualizar só a central não atualiza os aplicativos, e atualizar só o aplicativo
não acrescenta o contrato a outra central.

Para homologar uma central externa, valide entrada e saída com áudio nos dois
sentidos, encerramento, NAT/TURN, Wi-Fi/4G e atendimento em foreground/background.
Histórico, webhooks, gravações e push exigem suas integrações próprias; não são
habilitados apenas porque o registro SIP funcionou. Consulte também
[rede e limites de validação](/guide/voip-ipv6).

## Proxy SIP/SBC com relay RTP privado

Por segurança, quando um peer público anuncia um endereço privado em
`c=IN IP4`, a telefonia mantém a proteção NAT e usa o endereço de origem da
sinalização. Um SBC ou proxy SIP pode, porém, sinalizar por IP público e
encaminhar a mídia por um relay privado que seja roteável a partir do host VoIP.

Autorize somente os IPs públicos de sinalização desses proxies:

```dotenv
SIP_RTP_TRUSTED_PRIVATE_SDP_PEERS=203.0.113.20,203.0.113.21
```

Essa variável é uma allowlist de peers, não o IP público do ViperConnect. Ela
vale para offer, answer e re-INVITE. Deixe-a vazia para ramais diretos. Não use
wildcards, hostnames ou redes amplas. A configuração não cria rotas nem abre
portas: se houver NAT, encaminhe toda a faixa
`SIP_RTP_MEDIA_PORT_MIN`–`SIP_RTP_MEDIA_PORT_MAX` até o host VoIP.

No Docker Swarm, não use `network_mode: host`. O worker e a telefonia se
encontram pelo DNS da overlay interna. `5060/udp` permanece em `mode: host`, e
as faixas fixas RTP/WebRTC usam a sintaxe compacta aceita pelo stack. O modelo
Traefik deixa HTTP e WebSocket nas overlays; o modelo Nginx publica também
`9876/tcp` e `3097/tcp` no nó de borda. Veja [Docker Swarm](/guide/docker-swarm)
para baixar os stacks completos.

Os Composes para download já incluem essa topologia e o volume persistente do
serviço VoIP. Todos os containers ViperConnect usam a mesma imagem e tag;
`UNOAPI_PROCESS_ROLE=voip` seleciona o processo de telefonia, portanto não há
uma segunda imagem para baixar ou versionar.

Não declare `entrypoint` ou `command` no container de telefonia ou nos demais
serviços ViperConnect. O entrypoint oficial da imagem reconhece
`UNOAPI_PROCESS_ROLE=voip` e inicia o processo correto; sobrescrevê-lo também
impede o desligamento gracioso do worker Zapo.

## Onde cada parte roda

Uma única imagem e tag contém dois runtimes Node isolados:

| Processo | Responsabilidade |
| --- | --- |
| worker Zapo | sessão, sinalização da chamada, relay WhatsApp, RTP/SRTP e codec |
| telefonia | SIP/WebRTC, SIP/RTP, ramais, roteamento, gravação e bridge PCM |

O worker usa `zapo-js`, o plugin VoIP mantido dentro do ViperConnect,
`libmlow-wasm` e um pequeno helper nativo para o relay direto. A telefonia usa
seu próprio `package.json` e `node_modules`; bibliotecas WebRTC desse processo
atendem os ramais no navegador e não transportam a mídia do WhatsApp.

O transporte de relay segue contratos públicos validados para chamadas 1:1,
mas a sessão e a sinalização pertencem integralmente à Zapo. Entre os dois
processos trafegam apenas comandos de chamada e PCM mono a 16 kHz pelo bridge
autenticado.

O relay WhatsApp suporta endpoints IPv4 e IPv6 em paralelo, com sockets
`udp4`/`udp6` explícitos. Essa família é independente do SIP/RTP do ramal: um
relay IPv6 pode alimentar um ramal IPv4 sem NAT64. O protocolo híbrido usa a
Zapo como dona da sessão, contratos públicos do Meow Caller como referência de
fio e extensões próprias do ViperConnect para bridge, codec, dual-stack,
recuperação e telemetria. Veja [VoIP dual-stack IPv4 e IPv6](/guide/voip-ipv6).

### Identidade do dispositivo e autenticação do áudio

O worker deriva a chave SRTP de recepção para o dispositivo remoto confirmado
pela sinalização da chamada. Um dispositivo vinculado que atende, por exemplo
`:42@lid`, tem prioridade sobre a identidade genérica ou antiga do mesmo
participante no relay. A identidade específica da oferta recebida também é
preservada. Isso evita rejeitar áudio como `SRTP auth tag verification failed`
quando o aparelho principal funciona, mas um dispositivo vinculado não.

A seleção exige a mesma identidade base e domínio; não inventa dispositivos nem
equivalência PN/LID. Mantém a identidade local de envio, os aliases legados do
participante, a autenticação SRTP e a rejeição de replay. Não requer ENV nova,
recuperação das credenciais ou alteração nos apps. O log `voip_diag srtp_key_identity`
mostra somente identidades e indicadores, nunca as chaves.

Para diagnosticar silêncio apesar de SRTP válido, `voip_diag peer_audio_signaling`
registra somente codec/taxa anunciados no atendimento. `voip_diag audio_pipeline`
e o resumo `mediaDiagnostics` mostram contagens TX/RX, amostras, picos de amplitude,
tamanho total dos pacotes e histograma limitado dos bytes TOC (cabeçalho do codec).
O log periódico ocorre no primeiro e a cada 100 frames por direção. Não retém
PCM, payload de voz, gravação ou chave; pacote autenticado não prova fala audível.

No controle de 16/11/2026, WhatsApp Windows nativo falhou enquanto navegador e
celular do contato de comparação funcionaram. Um decoder no modo errado pode
aceitar pacotes e produzir silêncio sem erro; TOC, silêncio ou nome do aplicativo
não são detectores seguros de Opus/MLow. A 4.0.44 mantém a seleção atual de codec
e não declara esse caso Windows corrigido. Novos diagnósticos/canário permanecem
pendentes; analisar o executável pode ajudar, mas não substitui validação real.

Essa correção pertence ao plugin no **worker Zapo**, não ao processo SIP/WebRTC
de telefonia. Um hostpath de teste deve conter apenas seus arquivos CJS/ESM,
ser somente leitura e ter rollback dos mounts. Carregar o código exige recriar
o worker em uma janela sem chamadas nem backup/migração em curso, preservando
volumes, imagem e demais configurações. Atualização pelo Portainer pode remover
um overlay que não esteja incorporado à definição da stack.

Validar chamadas de entrada e saída com áudio nos dois sentidos, usando o
aparelho principal, um dispositivo vinculado e mais de um contato. Testes
criptográficos sintéticos e estado Online não comprovam áudio audível real.

## Fluxo de chamada

1. A sessão Zapo abre o bridge autenticado após ficar online.
2. A Uno consulta primeiro o contato por `peerJid` e depois pelo telefone confirmado no diretório da própria sessão.
3. Uma chamada recebida gera `call.incoming` com `callerPn`, `callerName` e `callerNameSource` quando disponíveis, mas não é atendida automaticamente.
4. O serviço toca todos os registros livres do ramal automático e os destinos imediatos do roteamento avançado.
5. Somente o primeiro registro ou destino que atende dispara `call.command: accept`; as outras pernas são canceladas com `answered_elsewhere`.
6. A Zapo conclui a sinalização e abre a mídia da chamada atendida.
7. Áudio usa frames binários PCM Float32 mono a 16 kHz; nunca JSON, base64 ou RabbitMQ.
8. Encerramento em qualquer perna fecha WhatsApp, SIP e o stream daquela chamada.

O nome segue a prioridade `displayName`, `pushName`, `username` e, por último,
o telefone confirmado. A resolução nunca cruza empresas ou sessões. O
`display-name` SIP e o `remote_identity.display_name` do WebRTC recebem o nome
normalizado; a URI SIP continua usando o número. CR/LF e caracteres de controle
são removidos, e aspas são escapadas com segurança. Sem telefone confirmado, o LID fica
somente em `remoteJid` para auditoria e não é apresentado como número.

Se o WhatsApp entregar um `<reject>` estranho para uma chamada recebida, o
worker o ignora porque a sessão não foi a iniciadora. Rejeição de uma chamada
de saída continua normal, e o cancelamento remoto de uma entrada continua vindo
por `<terminate>`. Esse guard não altera o caminho de mídia.

Cada chamada é isolada por `session + callId`. Não existem slots ou seleção de
dispositivo no roteamento ativo. `maxConcurrentCalls` é a capacidade única da
linha Zapo, compartilhada por locks de entrada (`inbound_call`) e saída
(`outbound_line`). O encerramento libera somente o lock da própria chamada.

O padrão é 2 e o valor pode ser ajustado entre 2 e 32. Se não houver capacidade
nas linhas autorizadas disponíveis, retorna `line_capacity_exhausted`. A variável
`VOIP_MAX_CONCURRENT_CALLS` define a capacidade anunciada pelo worker; mantenha
o valor igual ou acima do configurado nas linhas.

### Respostas de atendimento repetidas no WebRTC

O serviço VoIP processa uma única vez a admissão e a resposta de mídia de cada
transação INVITE. Respostas `2xx` duplicadas que chegam durante uma confirmação
assíncrona aguardam a mesma operação e recebem ACK; não reaplicam SDP nem enviam
BYE ao diálogo vencedor. Retransmissões depois do atendimento também recebem
somente ACK. Socket, tag From e CSeq devem corresponder à transação.

A regra não bloqueia outros dispositivos do mesmo ramal: cada registro possui
sua própria transação e o primeiro atendimento válido continua vencendo.
Rejeição, cancelamento e respostas realmente tardias continuam encerrando apenas
a perna correspondente, sem ressuscitar chamadas ou remover uma substituição.
Não há nova permissão, ENV ou rota de API; codecs, NAT/TURN, SIP/UDP e o motor
dos apps não mudam. Um CDR atendido não comprova áudio: valide DTLS conectado,
RTP e voz bidirecional. A correção foi preparada no código do serviço VoIP;
build/teste local não significa nova imagem, deploy ou homologação dos aparelhos.

### Seleção manual da linha de saída

Em **Telefonia → Roteamento avançado → Grupos de linhas**, selecione as
**Linhas disponíveis para saída** e ajuste a lista **Prioridade de saída (sem
prefixo)** com os botões **↑ / ↓**. A ordem é salva por grupo em
`outboundPrioritySessionIds` e preservada ao reabrir o formulário, independentemente
da ordem de cadastro das linhas. Linhas adicionadas entram no fim da prioridade;
desmarcar uma linha a remove da lista. Somente linhas da empresa selecionada
participam; mudar a empresa limpa escolhas incompatíveis. Requer acesso
administrativo à configuração da telefonia.

Sem prefixo, o roteador considera os grupos autorizados do ramal e usa, dentro
de cada grupo, a primeira linha habilitada, conectada e com capacidade nessa
ordem. Se a primeira estiver indisponível ou cheia, considera a próxima **antes
de originar** a chamada. A prioridade não altera as entradas nem significa
rediscagem automática após falha de uma chamada já iniciada. Havendo vários
grupos autorizados, a precedência entre grupos continua seguindo a distância
do grupo do ramal, a ocupação e a ordem de configuração já existentes.

Cada linha pode receber um `outboundAccessPrefix` opcional no cadastro de
**Linhas Zapo**. O formato aceito é asterisco, de um a seis dígitos e outro
asterisco, por exemplo `*81*`. Prefixos não podem se repetir dentro da mesma
empresa.

Sem prefixo, o roteamento avançado mantém a ordem configurada nos grupos de
linhas. Para solicitar uma linha específica em WebRTC, MicroSIP ou outro ramal
SIP, coloque o prefixo antes do telefone:

```text
5566996269251       → seleção automática
*81*5566996269251   → solicita a linha cadastrada com *81*
```

Os gateways SIP/UDP e WebRTC preservam o prefixo (inclusive `%2A`) até a
validação do roteador. Uma discagem com prefixo não é tratada como ramal interno.
O prefixo é removido antes de enviar o número ao WhatsApp. Ele não concede
acesso adicional: a linha precisa pertencer às rotas de saída já autorizadas
para o grupo do ramal e à mesma empresa. Prefixo desconhecido é recusado; linha
fora da rota é recusada; linha escolhida offline ou sem capacidade também falha
sem cair silenciosamente para outra linha. Chamadas internas entre ramais
continuam sem linha externa quando não há prefixo.

### IA pós-chamada: Groq, OpenAI e OpenRouter

Em **Empresas → IA pós-chamada**, selecione separadamente o provedor de
transcrição e o de resumo: Groq, OpenAI, OpenRouter ou compatível/personalizado.
Os provedores conhecidos preenchem a URL; personalizado permite editá-la.
Configurações antigas sem provedor explícito continuam usando a URL salva.

Ao selecionar OpenRouter, o modelo vira um dropdown carregado do catálogo
atual: transcrição consulta `output_modalities=transcription`; resumo lista
modelos que recebem e produzem texto. O catálogo é público, não envia chave nem
gravação e não garante crédito ou disponibilidade para a sua conta. Se falhar,
a tela informa o erro e preserva o modelo salvo, sem selecionar outro silenciosamente.
Para Groq/OpenAI/personalizado, o ID do modelo permanece editável.

O botão **Atualizar catálogo de modelos OpenRouter** consulta novamente as duas
listas sem apagar a escolha ou a chave digitada. Um modelo salvo que saiu do
catálogo continua identificado como salvo, sem troca automática. Assim como no
Super Admin do ViperChat, o servidor valida novos modelos ao salvar: transcrição
exige entrada de áudio e saída de transcrição; resumo exige entrada/saída de
texto. Modelo incompatível retorna `422 invalid_openrouter_model`; catálogo
indisponível durante uma mudança retorna `502 ai_model_catalog_unavailable`.
Em ambos os casos a configuração anterior permanece intacta. Salvar outros
campos sem trocar modelos existentes não exige disponibilidade do catálogo.
Essa consulta externa não bloqueia a fila de configuração da telefonia. Uma
alteração concorrente da IA retorna `409 ai_configuration_changed`, pedindo
reabrir a empresa para não sobrescrever a configuração mais recente.

Informe a chave correspondente a cada provedor. Trocar a URL/provedor não
reutiliza o segredo antigo; campo vazio mantém a chave somente no mesmo endpoint.
A chave de transcrição pode servir ao resumo apenas quando ambos usam o mesmo
endpoint. Chaves são ocultadas nas respostas e no painel. Somente administradores
gerenciam essa configuração e consultam `GET /admin/voip/console/ai/models`.

OpenRouter recebe o áudio MP3/WAV como JSON base64 em `/audio/transcriptions`
e o texto em `/chat/completions`. O preparo local limita cada envio a 20 MiB;
gravações maiores ou em outros formatos são divididas em PCM sem perdas, em
partes de até 600 segundos, e cada parte é codificada independentemente em MP3
mono 16 kHz/32 kbit/s. Isso evita perder áudio nas junções; o original é preservado.
O limite é 1 GiB de origem, 128 partes e 180 segundos para todo o preparo.
O worker exige FFmpeg e disco temporário disponível: a expansão PCM pode chegar
a aproximadamente 2,46 GB, além da origem e dos MP3s, sem carregar tudo na RAM.
Temporários são removidos após uso/erro. Chamadas longas ainda podem exceder
limites/tempo do provedor; falhas de preparação são explícitas, sem sucesso parcial.
Saldo insuficiente, modelo incompatível e outros erros seguem a fila/retry existente,
sem fallback para outro provedor. Áudio e transcrição saem do servidor para o
provedor escolhido: revise custos e política de dados antes de ativar.
Este recurso é pós-chamada; URA/agente de voz em tempo real permanece melhoria futura.

Referências: [transcrição OpenRouter](https://openrouter.ai/docs/guides/overview/multimodal/stt)
e [catálogo de modelos](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties).

### Completar DDI e DDD na saída

No cadastro da linha, `defaultDdi` e `defaultDdd` são sugeridos pelo número
brasileiro completo: `5566996269251` sugere `55` e `66`. Os valores são editáveis;
apagar e salvar mantém os campos vazios, sem restaurar a sugestão. Não há inferência
automática para outros países ou números incompletos.

No ramal, cada campo preenchido prevalece sobre o correspondente da linha
selecionada; vazio herda da linha. A seleção por prefixo ou pelo roteamento
avançado ocorre antes do complemento e continua respeitando permissões e capacidade.
Ramais internos não recebem complemento.

Com DDI `55` e DDD `66`, `996269251` vira `5566996269251`; números locais de
8 ou 9 dígitos exigem os dois padrões. Números de 10 ou 11 dígitos recebem apenas
o DDI. Números completos de 12 ou mais dígitos e internacionais com `+` não
recebem complemento. Para outros planos de numeração, disque o número completo
com `+`; as regras de comprimento são brasileiras e não removem código de operadora.
Os campos aceitam DDI de 1 a 3 dígitos e DDD de 2 a 4, sem zero inicial.
O editor usa as mesmas permissões de edição da linha ou do ramal.

Cada ramal também possui um **Modo de conexão SIP** independente da capacidade
da linha. **Ramal tradicional** permite uma chamada por registro conectado.
**Tronco SIP/PBX** permite vários diálogos pelo mesmo registro SIP/RTP, indicado
para Asterisk, FreePBX, Issabel e outros PABXs. O modo é explícito e nunca é
deduzido pelo `User-Agent`; configurações antigas permanecem como ramal
tradicional.

Em validação real de 2026-08-06, duas chamadas de saída simultâneas e duas
chamadas de entrada simultâneas foram mantidas na mesma linha, com áudio
bidirecional independente, encerramento normal e zero erro SRTP/Opus.

Se o número chamado também estiver conectado como sessão Zapo nesta instalação,
o WhatsApp gera uma perna recebida espelhada com o mesmo `callId`. Ela é
observada, mas não abre outro ramal, stream, gravação ou histórico. A perna de
saída continua sendo a dona da ponte de áudio, como numa chamada externa.

## API administrativa

Todas as rotas abaixo passam pela Uno e usam a mesma autenticação
administrativa da API. O navegador não recebe `VOIP_SERVICE_TOKEN`.

### Estado, chamadas e transferência

**Correção integrada à 4.0.37 / VoIP 0.1.67:** quando o REFER chega de
outro IP por mudança de caminho NAT, as tags do diálogo não bastam: o servidor
solicita autenticação Digest (`401` / `WWW-Authenticate`) do ramal de origem.
O cliente precisa reenviar o REFER autenticado, com Request-URI/realm corretos,
nonce válido e contador não reutilizado. Só então o peer do diálogo é atualizado.
Origem desabilitada, senha de outro ramal e tags inválidas continuam bloqueadas.
Mudança apenas de porta no mesmo IP mantém o comportamento anterior.
Não há liberação por subnet, Via ou Contact informado. Clientes sem suporte a
Digest no REFER não transferem por esse caminho. A correção está incorporada
ao código-fonte; em 2026-10-13 o usuário validou a transferência 1001 → 1010
na VPS com o hotfix temporário, no cenário de destino registrado com IPv6.
Publicar a tag aciona o build; não atualiza a VPS. Na atualização, retirar o host path
temporário para não sobrepor o código da imagem.

Release unificado: ViperConnect `4.0.37` com VoIP `0.1.67`, revisão
`9615a6f78582fb84a9f10647f98744cc41e1befe` fixada no workflow de imagem.

O áudio MP3/WAV enviado no grupo de ramais é reproduzido para o participante
WhatsApp enquanto o destino da transferência toca. Vale primeiro o grupo
habilitado da origem com áudio; depois o grupo do destino, na mesma empresa.
Entre vários grupos elegíveis, vale a ordem da configuração. O microfone da
origem é suspenso apenas durante a reprodução; outras chamadas não são afetadas.
O áudio repete até atender, recusar todos os destinos, atingir o timeout de
30 segundos ou encerrar a chamada. O CANCEL SIP preserva o destino exato do
INVITE, incluindo porta e parâmetros, para cancelar também o toque pendente.

O upload exige a autorização VoIP e o escopo da empresa já usados no console.
O worker precisa de ffmpeg e acesso ao arquivo persistido; falhas de decodificação
geram aviso sem silenciar a chamada original. São decodificados até 300 segundos
do arquivo. Esse fluxo cego não implementa URA ou agente de voz.
Após atualizar, valide no aparelho tanto a audição durante a espera quanto o
fim do toque ao desligar no WhatsApp.

#### Flash SIP, espera e transferência com consulta

O código atualizado trata o Flash por re-INVITE SIP/UDP e reproduz o áudio
configurado do grupo do ramal para a outra ponta, tanto em chamadas WhatsApp
quanto no coordenador interno SIP/WebRTC. O microfone do ramal em espera fica
isolado mesmo se faltar arquivo ou ocorrer erro na decodificação. Retomar,
transferir ou encerrar interrompe a reprodução e invalida resultados tardios.
Não reinicia o transporte nem a gravação original. Sem áudio configurado,
a espera fica silenciosa. O FFmpeg continua sujeito ao limite existente de
300 segundos/20 MiB por arquivo.

No **Intelbras TIP 125i**, use **Conta → Avançado → Flash Event = INVITE**,
salve e reinicie o telefone sem chamada ativa. DTMF é separado: para G.711,
INBAND envia os tons como áudio; payload 101 só se aplica a RFC2833, que a
ponte atual não negocia. SIP INFO para DTMF não é implementado.

Se o INVITE original passou pela MikroTik e o Flash chega diretamente do
telefone, a central exige Call-ID/tags corretos e autenticação Digest do
mesmo ramal para autorizar o novo IP. Responde 401 e o telefone precisa reenviar
o re-INVITE autenticado, com método, Request-URI, realm e nonce válidos.
Não há liberação automática por IP privado, Via ou Contact. Retransmissões
exatas não repetem a operação; CSeq antigo/alterado, ofertas concorrentes e
resultados após BYE não mudam a mídia.

Para consulta, coloque a ligação original em espera, chame outro ramal da
mesma empresa, converse e conclua pela função de transferência do telefone.
É necessário **REFER com Replaces** de uma consulta interna já atendida,
com duas pontas e sem outra transferência pendente. A central verifica as
duas tags, o dono da consulta e o destino, reaproveita a perna SIP/WebRTC já
atendida e não disca de novo para o ramal ocupado pela própria consulta.
Falha de mídia, escopo ou NOTIFY final desfaz os vínculos preparados.

A consulta mantém histórico/gravação próprios, finalizados como
`consultation_transferred`; seu áudio anterior não é incorporado à gravação
original. A chamada original mantém seu histórico/gravador após a troca.
Replaces malformado, consulta encerrada e empresa/ramal inválidos falham
explicitamente, sem fallback silencioso. Na consulta atendida, mantenha a origem
ativa até a confirmação transacional. Não há
conferência, consulta externa ou substituição arbitrária por INVITE/Replaces.

**Melhorias locais de 01/12/2026, ainda não implantadas:** a consulta SIP/UDP
recebe 183 com SDP e tom RTP até o atendimento real (200 com a mesma tag To).
É possível solicitar transferência cega por REFER e desligar antes do destino
atender. REFER/Replaces de consulta ainda chamando, inclusive `early-only`, exige
dono, duas tags, empresa e destino exatos; cancela a consulta e toca uma tentativa
nova ligada à chamada original. O telefone deve enviar REFER antes de cancelar
a consulta. Replaces inválido nunca vira transferência cega.

Sem atendimento no prazo vigente (30 s; native wake usa 5–60 s da empresa), ou
rejeição de todos os forks, a central tenta retornar à origem **uma vez, por 30 s**,
mantendo a outra ponta, música configurada e gravação. Origem ocupada/desativada,
mudança de empresa ou novo timeout encerram a chamada, sem laço ou sequestro de
outra ligação. Desligar a ponta mantida cancela também o retorno. Na chamada
WhatsApp, o retorno exige registro SIP/UDP/Web ativo na origem (como o Intelbras);
não desperta app nativo de origem suspenso. Chamadas internas preservam seu native
wake existente. O destino nativo da transferência continua suportado.

O backend ViperChat precisa ser atualizado **antes** do VoIP para aceitar a
[oferta com fonte liberada](/guide/voip-webhooks-contract). Não requer nova build
Android/iOS. Essas alterações não corrigem a ausência de BYE do iPhone nem
reduzem a janela de recuperação de rede.

Esses ajustes precisam estar na imagem/serviço implantado. Alterar o código
local não atualiza produção. Os testes sintéticos não homologam o firmware
do telefone: após implantar, validar espera audível, consulta ao destino,
transferência, cancelamento/retomada e encerramento por ambas as pontas.

- `GET /admin/voip/bootstrap`: retorna configuração, linhas Zapo, chamadas,
  reservas, registros SIP/WebRTC, histórico inicial e resumo de armazenamento;
- `GET /admin/voip/calls`: lista chamadas ativas;
- `POST /admin/voip/calls`: inicia chamada com `session`, `peerJid` e
  `extensionId`;
- `POST /admin/voip/calls/{callId}/{command}`: executa `accept`, `reject`, `end`
  ou `mute`;
- `POST /admin/voip/console/calls/{callId}/transfer`: transfere uma chamada
  ativa para `targetExtensionId`.

### Cadastro de linhas e sessões Zapo

- `GET /admin/voip/console/{resource}`: lista `companies`, `accounts`,
  `lineGroups`, `extensionGroups`, `sessions` ou `extensions`;
- `PUT /admin/voip/console/{resource}/{id}`: cria ou atualiza o recurso;
- `DELETE /admin/voip/console/{resource}/{id}`: remove o recurso;
- `GET /admin/voip/console/zapo-lines`: lista as linhas descobertas pela bridge;
- `POST /admin/voip/console/zapo-lines/{session}/assign`: altera posteriormente
  a empresa de uma linha já provisionada. `createBasicRoute` está depreciado e
  não controla mais a criação do ramal.

A sessão Zapo já é a origem da telefonia e não exige cadastro de dispositivo,
QR code, ativação manual ou seleção adicional. No bootstrap, conexão,
`session.status` e reconexão, a Uno garante automaticamente empresa, linha,
sessão de telefonia e ramal com usuário igual ao número da sessão. A empresa já
vinculada é preservada; depois é considerada a empresa da conta/linha e, por
último, `empresa-padrao`, criada quando necessário. Recursos gerenciados usam
`provisioningSource=zapo_auto`.

O bootstrap expõe em cada linha:

```json
{
  "automatic": {
    "extensionId": "ext_5566999554300",
    "username": "5566999554300",
    "status": "active",
    "registrationCount": 3,
    "freeRegistrationCount": 2,
    "busyRegistrationCount": 1,
    "transports": ["sip", "webrtc"],
    "basicInboundEnabled": true
  },
  "advancedRoutingConfigured": true
}
```

Após 60 segundos offline, o ramal automático é desativado, ocultado e seus
registros são encerrados. A reconexão reativa o mesmo ID, usuário e senha. Cada
linha possui `maxConcurrentCalls` de 2 a 32, compartilhado entre entrada e
saída. Configurações antigas com slots podem ser lidas uma vez para migrar a
capacidade, mas esses campos não participam do roteador ativo e o Manager não os
cria nem edita.

### Ramais, registros e roteamento

- `GET /admin/voip/console/extensions/{extensionId}/credentials`: retorna ao
  administrador usuário, senha, URI SIP e parâmetros WebRTC do ramal;
- `DELETE /admin/voip/console/extensions/{extensionId}/registrations/{registrationId}`:
  desconecta um registro ativo; use `type=webrtc` ou `type=sip_rtp` para limitar
  o transporte;
- `GET /admin/voip/console/extensionGroups/{extensionGroupId}/transfer-audio`:
  reproduz o áudio de transferência configurado;
- `PUT /admin/voip/console/extensionGroups/{extensionGroupId}/transfer-audio`:
  envia MP3 ou WAV binário, com até 15 MB, e aceita o nome em `X-File-Name`;
- `POST /admin/voip/console/router/resolve-inbound`: simula entrada com
  `sessionId` e `callId` opcional;
- `POST /admin/voip/console/router/resolve-outbound`: simula saída com
  `extensionId`, `target` e `callId` opcional;
- `GET /admin/voip/console/router/locks`: lista reservas ativas;
- `DELETE /admin/voip/console/router/locks/{lockId}`: libera uma reserva;
- `DELETE /admin/voip/console/router/calls/{callId}/locks`: libera todas as
  reservas pertencentes a uma chamada.

Ramais podem pertencer a vários grupos. `extensionGroupDistances` define a
prioridade numérica de cada grupo no roteamento: menor distância toca primeiro.
O simulador aplica as mesmas regras reais, mas não abre a chamada.

Por padrão, o ramal automático toca junto com os destinos avançados imediatos;
regras com atraso mantêm seu tempo e um ramal repetido é deduplicado. Em uma
sessão avançada, `routing.basicInboundEnabled=false` corresponde a **Desativar
atendimento básico**: somente a entrada automática deixa de tocar, enquanto o
ramal continua registrado e pode originar chamadas. A opção exige um destino
avançado válido; ao remover o último destino, o básico é reativado.

### Histórico, gravações e IA

- `GET /admin/voip/console/history`: filtra por `page`, `pageSize` (máximo 100),
  `search`, `startDate` e `endDate`; a busca inclui nome e número do contato;
- `GET /admin/voip/recordings/{recordId}`: reproduz ou baixa uma gravação pela
  fachada autenticada da Uno;
- `GET /admin/voip/console/recording/summary`: resume arquivos e bytes por linha;
- `GET /admin/voip/console/recording/settings`: consulta a configuração sem
  devolver segredos;
- `PUT /admin/voip/console/recording/settings`: configura disco local ou S3
  compatível, formato, estéreo, retenção e URLs assinadas;
- `DELETE /admin/voip/console/recording/accounts/{accountId}`: remove as
  gravações armazenadas da linha e retorna `deleted` e `bytes`.

Na retenção, `0` desativa a exclusão automática. Um valor maior remove apenas
a mídia local ou S3 que esteja finalizada, com status `available`, e cuja data
de término seja anterior ao corte. A limpeza roda ao iniciar o serviço, a cada
6 horas e depois de salvar a configuração. O histórico da chamada é mantido e
somente os campos da gravação são limpos; uma falha no storage preserva esses
campos para nova tentativa. O intervalo pode ser ajustado no serviço VoIP com
`VOIP_CALL_RECORDING_RETENTION_CLEANUP_INTERVAL_MS`.

A página **Telefonia** do Manager usa abas, grids e modais para empresas,
linhas, ramais e **Roteamento avançado**. O grid de ramais distingue
**Automático** de **Avançado** e oculta automáticos offline por padrão.
**Chamadas e gravações** ficam numa
única aba: chamadas ativas, histórico, player, download, configuração e resumo
de armazenamento usam o mesmo fluxo, sem repetir filtros ou registros. O serviço
VoIP não possui frontend nem usuários administrativos próprios; a Uno é a
interface única. O JSON interno não é exposto como editor de configuração.
Segredos já configurados aparecem apenas como indicadores e são preservados
quando o campo secreto não é reenviado.

Não existe estado **Aguardando empresa** nem botão **Ativar linha**. O
provisionamento é idempotente, preserva empresa, senha, Chatwoot, IA, grupos e
rotas existentes e usa o número da sessão como usuário. O administrador usa
**Credenciais** no grid de ramais para recuperar SIP e WebRTC e selecionar
**Ramal tradicional** ou **Tronco SIP/PBX**. No automático, somente esse modo é
alterado; identidade, senha, empresa e vínculos continuam gerenciados.

O mesmo ramal pode ser registrado em vários telefones SIP e navegadores WebRTC.
Todos tocam na chamada recebida; o primeiro que atende fica com a chamada e as
outras pernas são canceladas como atendidas em outro lugar.

Cada empresa pode configurar transcrição e resumo pós-chamada por IA. URLs,
modelos, idioma, prompt e a inclusão da transcrição são editáveis no Manager;
tokens já salvos não voltam para o navegador e um campo secreto vazio preserva
o valor existente. A configuração fica em `companies/{id}` dentro de
`aiSummary`, mantendo cada empresa isolada.

Cada linha também pode encaminhar a gravação ao Chatwoot. A opção
`chatwootRecording.privateNote` controla se o anexo entra como nota privada, e
o token salvo segue a mesma regra de preservação de segredo.

No histórico, gravações com estado `available` possuem os botões **Reproduzir**
e **Baixar**. A reprodução acontece em um player de áudio dentro do próprio
grid; a coluna **Contato** mostra `remoteName · remoteNumber`, e `remoteJid` e
`remoteNameSource` preservam a fotografia auditável do início da chamada. O
Chatwoot continua procurando conversas pelo número, nunca pelo nome, e a IA
recebe nome e número como contexto quando disponíveis. O processamento da IA é
configurado por empresa e independe do Chatwoot; quando ambos estão ativos, a
publicação da nota é opcional e não bloqueia a transcrição nem o resumo. O
histórico possui busca, período e paginação. O navegador recebe o áudio
pela fachada autenticada da Uno e nunca conhece o token interno do serviço VoIP.
O Manager também mostra quantidade e tamanho por linha e exige confirmação
antes da limpeza em lote.

## Eventos de chamadas no ViperChat

No Manager, um administrador abre **Telefonia → Empresas → Editar** e configura
**Eventos de chamadas no ViperChat**. Esse cadastro é independente de gravações
no Chatwoot. Informe URL base HTTPS, ID da conta, ID do serviço VoIP cadastrado
no ViperChat, identificador estável da origem e `api_access_token` de um usuário
administrador dessa conta. O identificador deve coincidir nos dois sistemas.

O segredo é somente de escrita: nunca é preenchido novamente na tela nem
retornado pelo proxy. Campo vazio preserva o token; **Remover o token salvo**
exige desativar o envio junto da remoção. Usuários comuns do Manager não podem
ler nem alterar essa configuração, mesmo tendo acesso à linha.

O formulário envia `viperchatWebhook` à rota administrativa existente de empresas.
Somente os ramais comprovadamente vinculados à empresa participam desse envio;
chamadas internas não dependem de uma linha WhatsApp. Participantes de outras
empresas ou desconhecidos não herdam essa autorização. A configuração antiga
do webhook por linha permanece protegida para compatibilidade, sem uso automático.
O serviço entrega snapshots ao endpoint
`/api/v1/accounts/{accountId}/voip/services/{serviceId}/events`, com cabeçalho
`api_access_token`. Não é Bearer, token interno VoIP, áudio ou AMI.
HTTPS é obrigatório; HTTP em loopback só é aceito em desenvolvimento.

O runtime do serviço precisa de SQLite persistente, RabbitMQ existente e
`VOIP_WEBHOOK_AMQP_ENABLED=true`, `VOIP_AMQP_URL` configurado com credenciais
do broker e, opcionalmente, `VOIP_WEBHOOK_QUEUE_PREFIX` e
`VOIP_WEBHOOK_MAX_ATTEMPTS`. Não exponha esses segredos no navegador.
Outbox transacional, publicação confirmada, ACK manual, retentativas com atraso
e fila de falhas protegem a entrega. Eventos repetidos são idempotentes.
A ativação não reenvia automaticamente todo o histórico anterior.

Salvar no Manager não instala nem habilita o receptor no ViperChat: as migrações,
worker e configuração do serviço de destino também devem estar ativos.
Recuperação REST agendada/checkpoint e notificações nativas CallKit/Android
continuam etapas separadas; webhook não registra um ramal nem muda o áudio.

Em **Envio de gravação e IA**, selecionar `legacy` mantém a integração antiga por
caixa de entrada. Selecionar `webhook` usa o processador ViperChat e desativa
efetivamente os dois publicadores antigos (gravação e nota de IA), inclusive
jobs pendentes, sem apagar token, caixa ou preferências legadas. A IA continua
sendo gerada e armazenada. Não há publicação simultânea nem fallback silencioso.

O evento `call.artifacts.updated` leva metadados e referência autenticada do áudio,
transcrição/resumo e prova numérica do destino. O ViperChat mantém uma nota
privada por chamada na conversa comprovada, respeita caixas parceiras WhatsApp oficial/
ViperConnect, deduplica anexo/nota e apresenta os artefatos junto do histórico.
Sem conversa inequívoca, conserva pendência em vez de criar conversa vazia ou
publicar na caixa errada. Não reabre atendimento nem envia mensagem pública.

Consulte o [contrato completo de envio VoIP](/guide/voip-webhooks), incluindo
todos os campos, opções, eventos, estados, JSONs, respostas HTTP, segurança,
retentativas e limites de compatibilidade.

### Diagnóstico e reprocessamento administrativo

Em **Empresas → Editar → Diagnóstico de entregas ao ViperChat**, o administrador
consulta contagens, estado, tentativas, próxima tentativa e motivo técnico de
cada evento. Não são exibidos payload, telefone, áudio ou credenciais. O painel
consulta até 50 entregas recentes; **Atualizar** refaz a consulta.

**Reprocessar evento** só aparece para pendente/falha definitiva com destino
original ainda compatível. Uma confirmação explica o escopo e precisa ser aceita.
O servidor verifica novamente empresa, evento, estado e destino e agenda o mesmo
evento sem mudar conteúdo, IDs ou tentativas. Não reenvia eventos entregues,
não redireciona a outra empresa e não usa parâmetros de destino no corpo.
`requestId` UUID torna a repetição do mesmo pedido idempotente. Conflitos retornam
409 e precisam de nova análise, nunca ampliação automática de escopo.
