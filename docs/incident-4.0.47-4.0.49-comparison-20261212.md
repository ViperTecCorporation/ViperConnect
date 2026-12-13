# Regressão 4.0.47 → 4.0.49: comparação verificada

Data: 12/12/2026. Sem restart, deploy, reconexão, replay ou mudança de dados na
VPS pelo agente. O operador voltou à 4.0.47; a imagem ativa foi conferida por
leitura. **Bloqueio IQ reproduzido e corrigido em DEV na preparação da 4.0.50;
homologação de produção permanece separada e não foi executada pelo agente.**

## Referências imutáveis

- 4.0.47: commit `010515194a8a00e5d0c63c257324ebdf45a5368e`.
- 4.0.48 retirada: `fe667d298dc44b979c11e81e735cc43ac580d4da`.
- 4.0.49 retirada: `4ec999d93550b173cf8882aa852b4826a5937be0`.
- Comparação: `git diff 01051519..4ec999d9 -- <arquivo>`; fontes pristinas dos
  SDKs/stores foram comparadas no cache Yarn, sem editá-lo.

## Alterações que atingem conexão/envio

| Componente | 4.0.47 | 4.0.49 | Caminho e relevância |
| --- | --- | --- | --- |
| SDK Zapo | 1.12.2 | 1.13.0 | `package.json`, `yarn.lock`: muda Noise, Signal/PQ, tarefas pós-login, retries e tratamento de stanzas `status` dentro da dependência |
| Stores SDK | Redis 1.3.0 / SQLite 1.2.0 | Ambos 1.4.0 | auth, prekeys/PQ e migrações; fazem parte do conjunto alterado, não só a fila |
| RPC AMQP | fila de resposta por chamada | cliente compartilhado, confirm, quotas e deadlines | `src/amqp.ts`, `src/services/amqp_rpc_client.ts`, `session_storage/rpc.ts` |
| SQL local | prepare por operação | cache limitado de SELECT e medição | `session_storage/database.ts`; também é usado pelo driver SQLite do SDK |
| Transporte adicional | sem patch Viper | patch de geração/recibos | `scripts/patch-zapo-transport.cjs`, introduzido **somente na 49** |
| Watchdog | episódio zera ao observar online | exige 30s observados estáveis e espaça recuperação | `zapo_transport_watchdog.ts`, alteração **somente na 49** |
| Runtime da imagem | Node 24.23.0 | Node 24.24.0 | `Dockerfile` não mudou: `node:24-bookworm-slim` flutuou entre builds |
| Pré-envio | idempotência condicionada à configuração | consulta prévia obrigatória no caminho Zapo, falha aborta envio | `src/jobs/incoming.ts`: evita duplicação sem evidência, mas indisponibilidade de storage passa a bloquear todo novo envio Zapo |

Entre os commits publicados 47/49, o único diff da fachada `client_zapo.ts` é o
wrapper de diagnóstico adicionado na 49. Não houve alteração ali entre 47 e 48. Os arquivos próprios de política
de conexão, DNS/família, proxy, registry do store e roteamento local/remoto do
DataStore estão **iguais**. Isso não absolve alterações indiretas do SDK,
runtime, SQL ou carga RPC.

A versão Web inicial exportada pelos dois pacotes pristinos é a mesma:
`2.3000.1055156383`, em `spec/version/version.json`. Portanto não há evidência
de que uma troca do número Web padrão explique essa regressão específica.
Overrides por sessão/worker continuam sendo configuração separada.

## O que a cronologia permite concluir

A queda já ocorria na 48, antes do patch e do watchdog novos. Assim, esses
ajustes **não são a origem exclusiva da regressão 47 → 48**. Na 49 o operador
também relatou envio bloqueado. Não assumir que ambos os sintomas têm a mesma
causa sem correlacionar as etapas de envio e storage.

Na amostra da 49, IQ timeout ocorreu antes de SOCKET_CLOSED/1006, seguido de
falha de abertura, timeouts de conexão e keepalive. A proteção de geração
produziu 210 `viper_stale_transport_frame` na última janela de cinco minutos
consultada. Isso identifica respostas atrasadas após descarte do transporte,
não explica a primeira queda. A coleta não registrou payloads, QR ou segredos.

Os testes/benchmarks anteriores de RPC e persistência não exercitaram uma
conta WhatsApp conectada. Os testes de geração reproduziram um defeito que
também existia na 1.12.2. Foi incorreto tratar essa correção secundária como
suficiente para substituir a versão que estabilizou a operação.

## Comparação isolada de Node/TLS

`scripts/validate-node-tls-family.cjs` usa HTTPS/WSS em loopback, servidor em
worker thread, CA sintética explicitamente confiada, TLS verificado e 20ms de
trabalho síncrono por requisição. Sem `.env`, contas ou rede externa. A mesma
implementação compilada de `ZapoDualProtocolFamilyAgent`, agent-base e ws foi
montada read-only nos dois runtimes, com rede Docker desativada, 256 MiB e um CPU.

| Caminho | Node 24.23.0 | Node 24.24.0 |
| --- | --- | --- |
| HTTPS nativo / WSS nativo | 120/120 aprovados | 120/120 aprovados |
| HTTPS / WSS com agente direto real | 120/120 aprovados | 120/120 aprovados |
| Controle: TLS sobre TCP já conectado | 120/120 aprovados | 120/120 ECONNRESET |

O controle reproduz [nodejs/node#68144](https://github.com/nodejs/node/issues/68144).
**Não reproduziu falha no nosso agente direto**, portanto não justifica atribuir
a ele a queda nem fazer downgrade de segurança do Node sem prova do caminho
afetado. O teste não cobre todos os servidores/tickets TLS nem carga real.
`PROXY_URL` não estava definida no ENV do worker consultado; configurações
por sessão não foram varridas nesta passagem.

Para repetir, forneça `NODE_TLS_LAB_CERT_DIR` com `cert.pem`/`key.pem` sintéticos
para o host fictício `tls-family.test` e monte o script, o módulo compilado,
`ws` e `agent-base`. Execute nos dois runtimes, sem montar `.env` ou volumes de
sessões. O controle pode falhar intencionalmente; os caminhos reais são assertions.
Certificado/chave temporários deste ensaio não são entregáveis.

Reexecução direcionada: cinco suítes / 80 testes aprovados (pré/pós-envio,
cliente RPC, database, agente IP e geração de transporte). Inclui a recusa
pré-envio quando a consulta de idempotência falha. Isso confirma o comportamento
do código atual, não a causa de indisponibilidade de storage na produção.
Validador documental: 69 páginas / 181 caminhos / 229 operações. Nenhuma nova
rota, bundle de aplicação ou imagem foi publicado nesta passagem.

Limpeza concluída: dois arquivos TLS exclusivamente sintéticos e seu diretório
temporário foram removidos. Os dois containers de ensaio eram `--rm`; suas
imagens locais baixadas pelo agente (cópia 49 e Node 24.23.0) foram removidas
após conferir ausência de containers dependentes. São regeneráveis/downloadáveis;
não houve limpeza de cache compartilhado, volumes ou arquivos na VPS.

## Retirada autorizada da 49

Tag Git local/remota `v4.0.49` removida. Não existia release GitHub publicada.
GHCR removido após conferir nome, tags e digest exatos:

- app, version ID `1754888567`, digest `f91fab0153b1f50ff14de96c63c5c45b9c58bbdf38652c0d06914d12d0c053e6`;
- docs, ID `1754848579`, digest `c7c15c4881e847a90c61937dfb6372fae075a68e3405778e6128bd7e38cb74a9`.

Os aliases `latest`, `4.0` e, no app, `4`, que pertenciam à 49 também foram
retirados. Não foram movidos para outra imagem. A ausência de tags 49/aliases
foi conferida pela API; tags/imagens 47 de app/docs foram reconferidas e
preservadas. Os commits e caches da VPS não foram apagados.

## Próxima validação necessária

Isolar o conjunto SDK/stores da 47 mantendo a RPC/SQL novos, e o inverso,
sem promover outra versão como estável antes de conexão/envio comprovados.
Testar também a leitura pré-envio sob indisponibilidade RPC/storage, sem
replay ambíguo. Investigar o atendimento de respostas IQ quando handlers
aguardam consultas; isso é fila interna do SDK, não sinônimo de RabbitMQ.
Não há neste relatório uma linha específica comprovada como causa inicial.

## Auditoria adicional do SDK e DEV

A comparação oficial contém oito commits entre `v1.12.2` e `v1.13.0`.
Pontos relevantes do código distribuído e das PRs oficiais:

- [Signal PQXDH #343](https://github.com/vinikjkkj/zapo/pull/343): pode ativar
  por `pq_keys_upload`/`pq_1on1_message_enabled`, ML-KEM e store compatível,
  independentemente de `noisePq`. Muda upload SET/ADD de prekeys, seleção de
  sessão `lid_pq`, key-fetch e retries. A descrição oficial registra que não
  havia sido exercitado contra contas com essas flags ativas no servidor.
- [Noise PQ #378](https://github.com/vinikjkkj/zapo/pull/378): opt-in separado,
  não configurado pelo ViperConnect. Adiciona chave de auth PQ e checagens de
  sessão descartada; não presumir que Signal PQ também esteja desligado.
- [ACK/status #358](https://github.com/vinikjkkj/zapo/pull/358): não é apenas
  um ACK adicional; o pacote final passa stanzas `status` pelo pipeline de
  mensagens/decrypt e muda a classe de ACK/recibo conforme o contexto.
- Stores Redis: limpeza em uma passagem SCAN e TTL deslizante GETEX.
- WaWebSocket, WaKeepAlive, WaNodeTransport, WaNodeOrchestrator,
  BoundedTaskQueue, WaNoiseHandshake e `spec/version/version.json` são
  byte a byte iguais entre os dois pacotes pristinos. O patch Viper da 49
  é uma diferença adicional, não parte dessa comparação upstream.

Auditoria read-only na produção já em 4.0.47: dez bancos SQLite consultados,
dez com schema PQ, uma linha `pq_migrated=1`, 212 registros Kyber e zero auth
com `server_static_pq_key`; zero erros. Somente contagens, sem ler/exportar
material criptográfico ou identificar contas. Isso comprova que houve
provisionamento PQ durante a atualização, **não que ele causou as quedas**.
Nenhum dado foi apagado/revertido; SSH encerrado.

Teste `zapo_sdk_upgrade_audit.ts`: três casos aprovados, sem abrir DB nem
socket. No runtime local com ML-KEM, as duas flags habilitam a política Signal
PQ do SDK/store reais, enquanto `WaComms` continua com `usedPq=false` por padrão.
Inclui ausência de capability e alteração dinâmica das flags. Junto à política
de conexão da aplicação: 30 testes aprovados.

DEV existente: projeto Docker `viperconnect-mobile-lab`; estavam parados todos
os seus containers. Somente Redis/RabbitMQ foram inicialmente iniciados.
Configurações reais finais 9251 e 3915 têm autoConnect ligado. O usuário
identificou **3915 como exclusiva de DEV**; não iniciar nem conectar 9251.
`validate-zapo-connection-canary.cjs` exige servidor/role/Redis de laboratório,
suffix autorizado, credencial já registrada e estado offline; não abre QR,
não envia mensagem, não sobe o bootstrap geral nem HTTP/webhooks.
Usa ClientZapo/lease/store reais e logger de eventos allowlist sem dados brutos.

Corrigido `lab/Dockerfile`: o script de transporte não era copiado antes do
postinstall. O build SDK 1.13 passou a instalação/patches, mas a importação de
imagem Docker ficou parada na extração por vários minutos. Cancelado somente
o processo filho buildx pertencente a esse build; Docker/ViperChat preservados.
Os canários com SDK montado read-only reutilizam o runtime Linux já existente,
com o mesmo dist atual e stores 1.4.0, sem duplicar sessão nem dados.
Os canários reais abaixo foram executados após a conclusão do build DEV;
isso não homologa a atualização em produção.

## Clientes concorrentes e escolha de versão — correções DEV

Comparação com a 47: `client_factory.ts`, `auto_connect.ts`, a política de
versão e o guard SDK não haviam mudado nos commits 48/49. O número Web padrão
dos dois SDKs também é idêntico. Não foi encontrado ali um rollback de versão
ou uma nova criação de cliente que comprove a causa da regressão relatada.

Foram reproduzidas duas lacunas preexistentes e corrigidas no fonte:

1. A fábrica consultava o cache antes da inicialização pendente. Dez solicitações
   duplicadas recebiam um cliente antes de `connect()` terminar. Após inverter
   essa consulta (preservando os fences de lifecycle/registro), nenhum retorno
   prematuro; a falha inicial também é compartilhada com os aguardantes.
   O teste não provou criação de duas instâncias; provou exposição prematura.
2. Dois eventos 405 por cliente iniciavam dois fetches no SDK: vinte buscas para
   dez clientes. O guard agora compartilha uma busca por instância e confere
   cliente/geração e identidade imutável do episódio antes de aplicar o override.
   Cinco cancelamentos durante o fetch resultam em zero connect/alteração de
   override nesses cinco, enquanto os outros cinco recuperam uma vez cada.
   Um resultado antigo não pode usar o episódio seguinte nem reativar cliente
   substituído. `recoverFromClientTooOld=true` no Web continua habilitado.

O guard de recuperação é por instância, sem patch de protótipo global; valida
o hook interno `runClientTooOldRecover` e os setters públicos de auth auditados
na [fonte oficial 1.13](https://github.com/vinikjkkj/zapo/blob/v1.13.0/src/client/WaClient.ts).
Ausência de hook retorna `zapo_sdk_recovery_unsupported_runtime`. Não salva a
revisão recuperada no Manager/ENV/credenciais, não altera versões entre sessões
e não habilita recuperação Android automática para Mobile Primary iOS.

### Matriz sintética com dez sessões

`scripts/validate-zapo-sdk-concurrency.cjs` usa SDK, Noise, Signal, SQLite pelo
factory de store real, servidor fake oficial 1.4.0 e os `autoConnect`/
`getClientProvider` reais. Apenas a borda do adapter `ClientZapo` é injetada,
assim como o inventário/configuração/sessionStore de fixtures: **não é o
bootstrap integral do worker/RabbitMQ/RPC nem dez contas reais**.

Execução Docker sem rede externa (`--network none`), 768 MiB e uma CPU por
ensaio; bancos exclusivamente sintéticos em `/tmp`, removidos no `finally`.
Não monta ENV/volumes de credenciais reais.

| SDK | Transporte | Flags Signal PQ no fake | Resultado |
| --- | --- | --- | --- |
| 1.12.2 | Mobile | false | 10 online, 300 envios decifrados no peer + 300 recebidos |
| 1.13.0 | Mobile | false | 10 online, 300 + 300 |
| 1.13.0 | Mobile | true | 10 online, 300 + 300, incluindo repetição após novas assertions |
| 1.12.2 | Web | false | 10 online, 300 + 300 |
| 1.13.0 | Web | false | 10 online, 300 + 300 |
| 1.13.0 | Web | true | 10 online, 300 + 300 |

Os ensaios Web fazem pareamento totalmente sintético antes do startup
concorrente. Alternam perfis default/pessoal/Business e versões sessão/worker/
SDK, conferindo **versão e plataforma no payload recebido pelo servidor**.
Dez adapters construídos e dez connects iniciais, zero cliente prematuro,
zero mistura de versão/perfil, timeout IQ ou falha de keepalive nas janelas
observadas. O fake não garante interoperabilidade PQ com o servidor real.

### Canários reais restritos à sessão exclusiva de DEV

Com stores 1.4.0 e Node 24.24.0 iguais nos dois canários: SDK 1.12.2 conectou
em cerca de 1,7s, ficou 90s estável e registrou oito keepalives; SDK 1.13.0
conectou em cerca de 0,7s, ficou 120s estável e registrou onze. Nenhuma queda
nessas janelas; flags PQ upload/1:1 eram false. Nenhum envio foi exercitado.
A sessão final 9251 não foi conectada; somente a 3915 autorizada.

Após o guard de versão, novo canário da 3915 com SDK 1.13.0: conectado em
1,6s, 60s estáveis, cinco keepalives, nenhum envio, queda, novo pareamento ou
login. Mesmas flags PQ false. O container transitório encerrou com código zero
e foi removido por `--rm`; o `finally` desconectou a sessão e fechou o registry.

### Validação completa e limites

507 suítes aprovadas, 5 já desativadas; 5.323 testes aprovados, 42 já desativados.
TypeScript runtime com e sem emissão, lint dos três fontes alterados, grafo
Zapo-only, sintaxe dos validadores e documentação (69 páginas, 181 caminhos,
229 operações) passaram. O teste vermelho de vinte fetches foi registrado
antes da correção; agora oito testes do guard e a integração real SDK/adapter
passam, inclusive cancelamento, episódio substituído e runtime incompatível.

Até esse checkpoint, nada desta investigação havia sido commitado, pushado,
publicado ou aplicado na VPS. A etapa posterior para a 4.0.50 está abaixo.
As duas lacunas corrigidas não bastam para atribuir a causa das quedas das dez
sessões reais. SDK/stores, RPC/SQL e interoperabilidade com flags reais ainda
precisam ser isolados se o sintoma voltar; não promover uma nova release com
base apenas nesta matriz verde.

### Temporário pendente por bloqueio de limpeza

O pacote fake oficial baixado apenas para estes ensaios permanece em
`C:\Users\caita\AppData\Local\Temp\viper-sdk-fake-8ac36a8d9e7748f59115634a0907554a`.
A chamada de limpeza foi rejeitada pela política da ferramenta antes de executar;
não se tentou outro mecanismo para contornar o bloqueio. Não é dado de sessão,
backup ou cache compartilhado; é regenerável por `npm pack`. Os containers
sintéticos eram `--rm` e já terminaram. A limpeza deste diretório **não está
concluída**. Não remover o SDK 1.12.2 do cache Yarn reutilizado nos testes.

## Bloqueio IQ reproduzido na manutenção PQ — preparação da 4.0.50

O operador autorizou continuar os ensaios em DEV, enviar textos técnicos apenas
ao seu número pela sessão exclusiva 3915 e gerar a imagem integrada 4.0.50
**depois** da correção e validação. Não autorizou deploy automático na VPS.

### Prova diferencial nova

`__tests__/services/zapo_pq_liveness.ts` usa SDK, orquestrador IQ, codec, Signal/
gerador PQ, store de memória e fila WaComms reais. Apenas Noise/socket são
sintéticos; o peer responde imediatamente aos IQs. Dez clientes concorrentes,
8/16/32 notificações `encrypt/pq_count` por cliente e IQ de reposição com
resposta de sucesso ou erro compõem doze cenários.

**Antes do patch:** seis controles PQ=false passaram; os seis cenários PQ=true
falharam, com todos os dez keepalives expirando e, em 16/32 notificações, ACKs
estagnados nos primeiros oito. Os oito slots inbound aguardam a mesma reposição
PQ, cujo IQ de resposta espera atrás deles. Esse handler de PQ não existe na
Zapo 1.12.2. Não é inferência a partir de timeout nem lentidão de criptografia:
o teste espera o ACK e a consulta de reposição terem saído antes de emitir ping.

`zapo_status_liveness.ts` reproduziu uma segunda saturação: oito status aguardam
um store controladamente lento e retêm o IQ correlacionado. Retry após decrypt
inválido já usa uma fila separada e não foi indevidamente alterado.

### Correção escolhida e revisão cruzada

Novo `patch-zapo-inbound-liveness.cjs`, posterior ao patch de geração V1,
adiciona estágio limitado de classificação/decode independente dos oito slots
de negócio. Só IQ `result/error` reconhecido no mapa de consultas pendentes da
conexão atual é resolvido antecipadamente. Demais frames mantêm o pipeline.
Não desabilita PQ, não aumenta concorrência de negócio, não destaca manutenção
com `void` e não altera chaves/certificados/política de replay.

Uma classificação ativa por cliente; filas compartilham 4096 créditos de espera
em vez de duplicar a capacidade. Probe: entrada até 256 KiB, saída de inflate
até 2 MiB e cache de payloads decodificados até 8 MiB por cliente (não é uma
medida de RSS). Fora do envelope, segue o decoder normal, sem rejeitar frames
legítimos. Cache cheio não impede probe de IQ: o fallback excepcional pode
decodificar uma mensagem normal novamente. `inflateFrame` customizado mantém
seu caminho anterior, sem probe antecipado.

Noise/geração são revalidados depois de awaits e antes de resolver a pendência.
Close liquida classificações ainda enfileiradas sem zerar contadores ativos.
Testes cobrem IQ comprimido, erro, desconhecido/get/set, observador que lança,
overflow, decode antigo com ID reutilizado e formatos CJS/ESM/idempotência.
O checker final exige os seis componentes CJS/ESM e o guard 405 compilado.

Na primeira aplicação, os novos casos PQ/status ficaram verdes, mas a suíte
antiga detectou duas incompatibilidades (overflow síncrono repetindo fechamento
e instalação de probe em transporte sem resolver). Foram mantidos como bloqueios
de release para ajuste, sem remover testes nem publicar a imagem intermediária.

### Envio real autorizado

Dois ensaios separados na mesma conta exclusiva de DEV, sem iniciar a final9251:

| SDK | Aceite de um texto pelo adapter | Recibo real | Observação |
| --- | --- | --- | --- |
| 1.13.0 | 650ms | delivered | 120s estáveis, onze keepalives |
| 1.12.2 | 691ms | delivered | 90s estáveis, oito keepalives |

Um texto por execução, mesmo destinatário autorizado, sem reenvio ambíguo.
Ambos usaram stores1.4/Node24.24 e a conta tinha PQfalse; não é baseline integral
da47 nem interoperabilidade PQ real. O canário recusa SDK12 se o estado já tiver
migração PQ. IDs/números/conteúdos de conversas não são registrados no relatório.

### Limites preservados

O bloqueio é um mecanismo concreto de regressão novo na1.13, mas não demonstra
que cada queda anterior teve o mesmo gatilho. O caso real PQligado ainda não
foi exercitado. Não forçamos flags do servidor nem removemos chaves reais.

Auditoria independente de RPC/SQL: 63 testes direcionados aprovados, sem RED
novo. Auth/prekeys do worker dono usam SQLite local, não a RPC compartilhada.
A consulta pré-envio obrigatória pode explicar bloqueio secundário se o storage
falhar; não foi demonstrada como causa primária da perda do socket.

Manutenção PQ nativa tem lifecycle próprio; o ajuste de liveness não fornece
garantia nova de drain em migração/backup. A investigação não remove guardas de
armazenamento nem autoriza apagar/reconstruir credenciais. Os manifestos dos
workflows devem ser conferidos antes da implantação.

### Resultado final DEV antes de publicar a 4.0.50

Depois da revisão cruzada, o marcador final é
`VIPER_ZAPO_INBOUND_LIVENESS_V2`. Overflow volta a ser reportado na microtask,
preservando a geração do burst; transporte standalone sem resolver mantém a
entrada anterior; filtros de stanza registrados/registry desconhecido conservam
o caminho original em vez de serem contornados pela prioridade.

Cinco suítes cruzadas passaram juntas: **62 testes**, incluindo a matriz PQ
dos dez clientes, status, geração/overflow e guard de imagem. A suíte completa
com cobertura passou: **510 suítes / 5.362 testes**; cinco suítes/42 testes
opcionais anteriores continuam desativados. Cobertura de linhas 76,09%, funções
75,76% e branches 64,58%. Nenhum teste removido para liberar a versão. Build,
TypeScript, lint, lock Baileys, grafo Zapo-only e docs passaram.

Ensaio mais completo em `validate-zapo-adapter-concurrency.cjs`: ClientZapo e
SQLite Uno/SDK reais, dez contas sintéticas com envio/recebimento e lookup
concorrente. PQoff: 200+200 mensagens, 32,2s e 24 keepalives; PQon: 200+200,
29,5s, dez uploads de prekeys PQ e 17 keepalives. Ambos dez online, zero
timeouts/duplicações/retornos prematuros, um construtor/connect por conta e
610 notificações de invalidação SQLite. O controle Redis é fixture, sem
RabbitMQ. O FakePeer usa ratchet clássico, sem prova de interoperabilidade
KEM real.

O primeiro ensaio desse adapter detectou dez timeouts `group.list`. Um ensaio
isolado de 35s provou que o fake1.4 não implementava `get/w:g2/participating`.
Adicionado somente esse handler, com lista vazia e exatamente uma resposta por
conta; a assertion de zero timeout foi mantida. Não esconder falha de fixture.

Repetição Web com V2, dez clientes/PQtrue: 300+300 mensagens, dez online,
zero retorno prematuro/timeout, versão/perfil isolados no payload real do peer.

Canário real final com SDK1.13/V2 confirmado nos seis artefatos: texto aceito
em592ms, recibo **delivered**, 180s estáveis e 17 keepalives; PQfalse nesta conta.
Somente a3915 autorizada, nenhuma produção ligada ou alterada. Três textos
de teste ao operador no total (A/B e final), sem reenvio ambíguo. Containers
transitórios encerrados/removidos; fixture fake externa preservada pelo bloqueio
de limpeza já descrito, 855.194bytes/205arquivos. Caches compartilhados intactos.

Release integrada50 foi autorizada após esses gates. O VoIP permanece0.1.76
na revisão imutável já documentada, sem necessidade de nova tag desse serviço.
Publicar a imagem não é aplicar em produção; conferir os
[workflows da tag](https://github.com/ViperTecCorporation/ViperConnect/actions?query=branch%3Av4.0.50)
e o manifesto GHCR da4.0.50 antes de atualizar.
