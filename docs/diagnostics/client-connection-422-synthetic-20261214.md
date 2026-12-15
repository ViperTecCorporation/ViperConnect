# Diagnóstico sintético de conexão ViperChat → ViperConnect

Análise local de 14/12/2026 (America/Cuiaba). Sem conexão, envio, reconexão ou
alteração de configuração do cliente. O número foi usado somente para correlacionar
os anexos; abaixo fica identificado pelo final 2548.

## Evidência dos anexos

API: `unoapi-7cffcdc69f-h9ncj-unoapi.log`, 20:37:23–20:56:25.
Worker: `unoapi-worker-zapo-7cdcd845b8-79s42-unoapi-worker-zapo.log`,
20:37:47–20:54:21. Os arquivos usam UTC (15/12); horários acima são Cuiabá (14/12).

- Worker linhas 7297/7298: `mode=stored-auth`, `profile=default`.
- Linha 7360: `ZAPO_CONNECTION_POLICY`, **transport=mobile**.
- Linha 7507: conexão automática concluída às 20:37:50.
- Não foi localizado HTTP 422 nem `/register` dessa sessão no trecho anexado.
- Há `Ignore invalid webhooks redis config ... expected array`. Isso mostra
  configuração de webhooks com tipo incompatível, não prova a causa do 422.

`default` é compatível e obrigatório para o Mobile Primary no controller atual.
Não é prova de autenticação QR/Web: o SDK usa o registro nativo/deviceInfo. Não
desvincular nem trocar perfil com base somente nesse rótulo.

## Primeira reprodução, sem rede nem banco

Executado o fonte local de `Whatsapp::UnoapiWebhookSetupService`, do checkout
ViperChat, com canal sintético, respostas HTTParty controladas e agendamento
substituído por stub. Ruby do container DEV apenas interpretou o código por stdin;
nenhuma aplicação Rails, banco, HTTP real ou worker foi executado. Não comprova
que esse fonte está implantado no cliente. Os testes de controller/política/perfil
do ViperConnect também passaram (56 casos).

Entradas relevantes reproduzidas: `connect=true`, `connection_type=qrcode`,
`zapo_web_client_profile=null`, `url=null`, `api_key=null`. URL/token foram
fornecidos como configuração sintética resolvida, simulando fallback configurado.
Não foi testado que o fallback do cliente realmente existe.

| Register | Envio de connect... | Retorno do serviço | Erros do canal |
|---|---|---|---|
| 200 | 200 | true | 0 |
| 409 | Não executado | true | 1 |
| 200 | 503 | false | 1 |

Em todos os cenários, o JSON montado é válido e `zapoWebClientProfile` é omitido
quando o perfil de entrada é null. O controller ViperConnect preserva o perfil
salvo e aceita `default` no Mobile Primary. O modelo ViperChat usa esse serviço
na validação de credenciais; erros adicionados ao canal podem impedir salvar e
chegar como 422 no endpoint Rails. Este teste **não executou o endpoint Rails**
nem reproduziu o retorno exato do cliente.

## Teste adicional nos ambientes DEV reais

Após solicitação do usuário, foram usados o canal 42 do ViperChat DEV e o
Mobile Primary final 3915 do ViperConnect DEV. O ViperConnect local estava
parado; Redis, RabbitMQ e web foram iniciados. Um worker temporário conectou
somente o primário, com backups automáticos desativados nesse processo. A sessão
final 9251, potencialmente compartilhada com produção, ficou offline sob uma
reserva temporária adquirida por NX, sem alterar sua configuração. Nenhuma fila
antiga foi purgada ou reprocessada; o broker de mídia permaneceu parado.

Foi executada a validação real do modelo `Channel::Whatsapp`, com o canal
existente e os parâmetros informados adaptados à identidade DEV. O `/register`
foi HTTP real para **apidev**, com o primário online. O envio auxiliar `/messages`
foi interceptado apenas no runner; nenhuma mensagem real foi enviada. A tarefa
de sincronização de contatos foi suprimida apenas nesse runner, sem enfileirar
trabalho. Não foram salvas alterações no banco ViperChat.

| Registro real | Envio auxiliar controlado | Validação real |
|---|---|---|
| 200 | 200 | Válida, sem erros |
| 200 | 503 | `ActiveRecord::RecordInvalid`, mapeado pelo Rails para **422** |

No segundo cenário, o canal recebe tanto o erro do envio quanto
`Provider config Invalid Credentials`, apesar de o registro ter retornado 200.
O salvamento foi executado dentro de transação com rollback de proteção; a
validação recusou antes de qualquer persistência. O hash da configuração
ViperChat antes/depois confirmou que ela permaneceu inalterada. Isso reproduz
o caminho de validação que gera 422, não o endpoint HTTP autenticado completo.

### Campos nulos e isolamento de destino

Foi identificada uma diferença real no DEV: o canal tinha URL específica
`apidev.vipertec.net`; ao aplicar `url=null`, a resolução do modelo passou para
`unoapi.vipertec.net` pela configuração global/ENV. A guarda do teste bloqueou
esse POST antes de atingir produção. Para continuar, foi definido o endpoint
DEV **somente no ENV do runner**, sem persistir uma nova configuração global.
Portanto, o teste não enviou registro ou mensagens para a produção.

O formulário envia `url=null` quando o valor selecionado coincide com a URL
global do frontend; isso não significa automaticamente um bug. É necessário
conferir se frontend, ENV e configuração global do backend resolvem o mesmo
destino no cliente. Neste DEV, aplicar manualmente null à URL específica mudou
o destino; não está comprovado que o cliente tenha essa mesma divergência.

Com o destino isolado corretamente, `zapo_web_client_profile=null` foi omitido
no request real para `/register`, que aceitou a sessão Mobile Primary. Não foi
confirmada falha de perfil, sintaxe JSON, credenciais ou SDK nesse cenário.

### Restauração e limpeza

O teste modificou temporariamente apenas quatro campos no ViperConnect:
`sendTranscribeAudio`, `ignoreHistoryMessages`, `webhooks` e
`zapoWebClientProfile`. Um snapshot privado e temporário no Redis DEV preservou
a configuração; a restauração conferiu identidade/geração e ausência de mudança
concorrente, após encerrar o worker de teste. Os quatro campos foram restaurados,
mantendo a sessão offline como antes do teste. Credenciais nativas não foram
apagadas ou restauradas para uma cópia antiga.

Worker temporário, snapshots Redis e reserva de proteção foram removidos. Web,
Redis e RabbitMQ DEV ficaram iniciados, sem worker WhatsApp nem broker de mídia.
O ViperChat DEV já existente permaneceu ativo. O container Redis descartável
usado para testar a exclusão SQLite também foi encerrado/removido. Sem deploy,
commit/push, alteração de código ViperChat ou atuação na produção.

## Conclusão e pendência do cliente

Não há evidência de JSON malformado nem de mudança do transporte mobile por
causa de `default`. Foram reproduzidos caminhos que invalidam o canal por falha
do register ou do envio auxiliar, incluindo o mapeamento real 422 na validação
Rails. O tratamento que chama falha de envio de `Invalid Credentials` mascara
a etapa que falhou. Para isolar a ocorrência real do cliente, é necessário o
corpo **Response** do 422, a rota Rails e horário, ou os logs ViperChat desse
mesmo intervalo. O request sozinho não identifica a etapa que falhou. Os
testes DEV acima não comprovam que a mesma causa ocorreu no cliente.

## Resposta real recebida e análise adicional — 15/12/2026

O usuário forneceu capturas do DevTools com o request de atualização de inbox
no ViperChat (`/api/v1/accounts/{account}/inboxes/{inbox}`), iniciado pelo formulário
UnoapiConfiguration. O corpo do 422 contém `attributes: ["provider_config"]`
e uma mensagem equivalente a:

```json
{
  "message": "Provider config {\"status\":\"error\",\"message\":\"Não foi possível concluir a solicitação. Tente novamente ou entre em contato com o suporte.\"}",
  "attributes": ["provider_config"]
}
```

### O que essa evidência permite concluir

- É uma resposta de validação do ViperChat sobre `provider_config`, não uma
  mensagem explícita de erro de parse JSON. O frontend mostra a validação; a
  pilha JavaScript da captura não identifica a causa técnica remota.
- No fonte ViperChat inspecionado, `UnoapiWebhookSetupService` adiciona o corpo
  de respostas não exitosas a `errors[:provider_config]`. O tratamento de
  `ActiveRecord::RecordInvalid` concatena `errors.full_messages`, preserva o
  atributo e retorna 422. O status da API provedora pode ser diferente de 422.
- A frase interna é exatamente o fallback `internal_error` de
  `src/services/api_messages.ts` no ViperConnect. `api_error_localization.ts`
  substitui mensagens desconhecidas pelo fallback; só preserva `error_code`
  quando encontra um identificador simbólico reconhecível no formato esperado.
- O catch genérico de `/register` monta uma mensagem começando pelo telefone,
  seguida de `could not create, error: ...`. Esse formato não gera identificador
  simbólico nessa camada, podendo resultar exatamente no corpo genérico recebido.
  Isso é um caminho compatível, não prova de qual exceção ocorreu no cliente.
- No fonte atual, falha de `/register` adiciona o corpo e retorna true; falha
  do envio auxiliar retorna false, e a validação acrescenta também
  `Invalid Credentials`. A captura não mostra esse complemento, favorecendo
  investigar primeiro `/register`, mas a revisão implantada no cliente e a
  ausência de outros erros precisam ser confirmadas. Não concluir a etapa
  apenas pela ausência desse texto.

### Reprodução e nova conferência

Executada apenas a função real `localizeApiError`, carregada por ts-node, com
uma mensagem sintética de falha de registro e número fictício. Resultado
idêntico ao objeto interno `{status:"error", message:<frase genérica>}`; sem
HTTP, banco, sessão ou mensagem reais. Os nove testes existentes de
`__tests__/services/api_messages.ts` passaram. Não se introduziu correção runtime.

Nova varredura local e saneada dos anexos anteriores: 45.631 linhas no log API,
128.245 no worker; nenhum `/register`/erro de registro correlacionado à sessão
final 2548, nenhuma ocorrência da frase genérica. Não há como atribuir a esses
anexos o request exibido agora. Ocorrências de números em outros campos não
foram tratadas como prova de HTTP 422.

### Pendência exata

Correlacionar o log **da API ViperConnect** com o instante do clique e a sessão,
incluindo rota upstream, status, versão implantada e erro original; complementar
com o log Rails do mesmo request. Não é necessário novo Request Payload: a
Response pedida foi recebida. Não há confirmação de perfil incompatível,
JSON malformado, senha inválida ou falha Meta. Não desconectar, excluir SQLite,
alterar identidade/perfil ou registrar outra sessão para contornar o problema.

Melhoria de diagnóstico a implementar mediante autorização: retornar código
técnico estável e identificador de correlação, registrar a causa original
saneada no servidor, e distinguir registro de envio auxiliar no ViperChat.
Não expor tokens, corpo de configuração, credenciais ou stack trace ao usuário.

## Defeito reproduzido: array vazio regravado por Lua — 15/12/2026

Após o usuário direcionar a análise para Mobile Primary já conectado e a
introdução do provisionamento SQLite, foi localizada e reproduzida uma cadeia
concreta no ViperConnect. Nenhuma correção funcional foi aplicada nesta etapa.

### Causa comprovada no teste local

1. `mobile_primary/connection_runtime.ts` cria a configuração do primário com
   `webhooks: []` e provisiona o armazenamento antes de ativar a conexão.
2. `session_storage/provisioning.ts` usa `RECORD_PROVISION_LUA` e
   `CONFIRM_PROVISION_LUA`, que fazem decode/encode da configuração inteira.
3. O cjson do Valkey DEV converte o array vazio em objeto vazio:
   `{"webhooks":[]}` → `{"webhooks":{}}`. Isso ocorre mesmo quando o receipt
   seleciona Redis; não depende de haver um arquivo SQLite.
4. `getConfigRedis` ignora `webhooks` bruto não-array, de modo que o worker pode
   continuar conectado usando uma configuração efetiva válida. Isso não corrige
   o objeto persistido: a leitura bruta `redis.getConfig` ainda retorna `{}`.
5. No `/register` de um primário, o controller passa
   `storedConfig.webhooks || []` a `mergeMobileWebhooks`. `{}` é truthy, não vira
   array, e `current.map` lança **`current.map is not a function`** antes de
   `setConfig`, reload ou novo provisionamento.
6. O catch responde HTTP **400** com mensagem técnica começando pelo telefone.
   A camada de localização remove o detalhe e gera exatamente o objeto
   `{status:"error", message:<frase genérica do cliente>}`.
7. O caminho de validação ViperChat já identificado adiciona esse corpo a
   `provider_config` e termina como HTTP **422** para o navegador.

O setter normal já usa `webhookList`, que reconhece somente o objeto vazio
legado como lista vazia, preservando o bloqueio para estruturas não vazias
inválidas. O merge especializado Mobile Primary é executado **antes** desse
setter e não usa essa compatibilidade. Isso explica a diferença para o caminho
tradicional, não uma incapacidade geral de a API ler sessões SQLite.

### Reprodução reexecutável e limites

Roteiro salvo: `scripts/diagnostics/reproduce-mobile-register-422.cjs`.
Executar `node scripts/diagnostics/reproduce-mobile-register-422.cjs` no checkout
com dependências instaladas e o container DEV Valkey já em execução.

- Prova Lua com `EVAL_RO`, zero chaves passadas e zero comandos de banco reais:
  primeiro o roundtrip simples; depois os **dois scripts reais de provisionamento**
  com `redis.call` local substituído por um adapter de memória dentro do Lua.
  Ambos retornaram 1 e mantiveram `webhooks: {}` ao final. Não houve SET/PUBLISH
  real, leitura de sessão real, conexão WhatsApp ou tarefa enfileirada.
- Controller real carregado via ts-node, com dependências Redis/reload/RPC
  substituídas antes do import. A leitura efetiva simula o comportamento
  normalizador inspecionado em `getConfigRedis`; o teste não executa o setter
  Redis real nem um request HTTP/Rails completo.
- Matriz: dois valores de `SESSION_STORAGE_DEFAULT` × dois backends do primário
  existente × três formatos/caminhos = **12 cenários** com assertions.

| Cenário | Resultado nas quatro combinações de default/backend |
| --- | --- |
| Primário importado/autoConnect=true, `webhooks: []` | HTTP 200 |
| Mesmo primário com `webhooks: {}` vindo de Lua | HTTP 400, exceção `current.map is not a function`, corpo genérico idêntico ao cliente |
| Sessão tradicional com o mesmo objeto vazio | HTTP 200 no controller com setter mockado |

Nos quatro casos de falha: zero chamadas a setConfig, reload ou provisionamento;
configuração sintética permaneceu idêntica. Nos demais, a gravação é exclusivamente
do adapter de memória. Mudança do default não migrou qualquer sessão existente.

Também passaram **cinco suítes / 85 testes existentes**: registro,
provisionamento, mensagens públicas de erro, configuração de webhooks e bootstrap
Mobile Primary. Os testes atuais de provisionamento usam um mock de eval baseado
em JSON.parse/JSON.stringify de JavaScript, que preserva `[]`; portanto não
detectavam a semântica cjson do Redis/Valkey. Não anunciar esse total como validação
de uma correção: o defeito continua presente e foi reproduzido separadamente.

### Evidência correspondente nos logs fornecidos

Para a própria sessão final 2548 foram confirmados avisos
`Ignore invalid webhooks redis config ... expected array`:

- API: linhas 931, 992 e 1053, aproximadamente 00:37:34 UTC de 15/12
  (20:37:34 Cuiabá de 14/12).
- Worker: desde a linha 321 e repetidamente até a 125338, entre 00:37:48 e
  00:53:48 UTC, inclusive antes/depois da conexão registrada nos anexos.

Isso comprova um campo persistido não-array nessa sessão e é compatível com a
cadeia reproduzida. Os avisos não revelam o valor bruto exato; sem captura da
configuração bruta saneada ou a exceção do clique, não declarar prova definitiva
de que o objeto era especificamente `{}` naquele request. A ausência do
`/register` correlacionado nos anexos continua sendo uma limitação, não foi
preenchida com uma exceção inventada. É a causa provável com evidência mais forte
até aqui, não mera suspeita baseada no perfil `default`.

### Relação com Redis, SQLite e correção recomendada

No código atual, Mobile Primary **pode usar Redis ou SQLite**: a seleção está em
`primary_bootstrap.ts` e `ZapoStoreRegistry` respeita o descriptor. Metadados e
coordenação continuam no Redis; `useRedis:true` isoladamente não comprova onde
estão os dados nativos. Um primário legado sem descriptor, já importado, segue
Redis. O erro estudado ocorre na configuração/merge de webhooks antes de qualquer
tentativa de escolher outro armazenamento no `/register` de sessão existente.

A relação concreta com a introdução do storage é a nova regravação integral por
Lua. A falha não exige ativar SQLite nem trocar o storage do cliente. A revisão
histórica `7c373c2c`, que introduziu os recursos SQLite, já contém esses scripts.

Correção proposta, **ainda não aplicada**:

1. Usar a normalização estrita de webhooks persistidos também antes do merge
   Mobile Primary: aceitar o `{}` vazio legado como `[]`, sem transformar objetos
   não vazios ou valores arbitrários em ausência de destinos.
2. Preservar tipos JSON nas gravações CAS de configuração, preferencialmente
   preparando o JSON novo em JavaScript e validando o estado esperado no Lua,
   sem enfraquecer comparação integral, owner, geração, receipt ou locks.
3. Auditar os demais writers Lua de configuração em migração, reconexão,
   backup/restauração e remoção. Há outros `cjson.encode(cfg)`; não limitar a
   prevenção ao primeiro script nem alterar tipos de campos não relacionados.
4. Acrescentar teste real de semântica Lua e regressão de `/register`, além de
   testes de preservação dos demais destinos, repetição idempotente e dados
   inválidos. Não reparar em massa o Redis do cliente nem reiniciar o primário.
5. Retornar diagnóstico técnico estável e saneado no erro público, distinguindo
   falha de registro de envio auxiliar no ViperChat, sem divulgar credenciais.

Sem alterações runtime nos dois projetos, sessão real, banco SQLite, filas,
credenciais, restart, commit/push ou deploy nesta investigação. Apenas este
relatório e o roteiro diagnóstico foram adicionados/atualizados.

## Correção preparada para a próxima release — 15/12/2026

Após autorização explícita do usuário, foram aplicadas as correções no
ViperConnect, sem editar o ViperChat nem operar em produção.

- `mergeMobileWebhooks` usa `webhookList(..., 'stored')` antes de criar o Map.
  O `{}` vazio legado é recuperável; um objeto não vazio/string inválida é
  rejeitado com `409 session_webhooks_invalid`, sem remover destinos.
- O controller trata `MobileDeviceError` explicitamente. Entrada inválida de
  webhooks do primário retorna `400 mobile_webhooks_invalid`, em vez de cair no
  catch genérico; catálogo PT/EN preserva `error_code` e explica a configuração.
- `session_config_json.ts` fornece um encoder Lua **específico de configuração**:
  mantém a propriedade `webhooks` como `[]` quando a tabela está vazia. Remove
  temporariamente só essa propriedade para codificar o restante e a restaura
  no objeto Lua, sem marcadores mágicos, regex de JSON, novas chaves Redis ou
  comparação CAS mais fraca. Não é um serializador genérico de arrays.
- Aplicado aos 12 pontos de gravação encontrados em dez arquivos: receipts de
  provisionamento e confirmação, catálogo, estado de conexão, retomada e
  conclusão de migração, reconciliação, remoção SQLite/Primary e backup/remoção
  de transferência. Não deixa o próximo evento de conexão recriar `{}`.
- As condições existentes de identidade, geração, owner, tarefa, lease e CAS
  foram mantidas; não houve migração de dados, remoção de credenciais, novo
  pareamento ou reconfiguração global do padrão Redis/SQLite.

### Verificação após correção

O roteiro `scripts/diagnostics/reproduce-mobile-register-422.cjs` agora funciona
como teste de regressão: executa os scripts reais de receipt, confirmação e
catálogo no Lua do Valkey DEV, com comandos de banco substituídos por memória e
`EVAL_RO` sem chaves reais. Confirma `webhooks: []`, descriptor SQLite correto
e rejeição sem mutação para tentativa, owner e geração incorretos. Os mesmos
12 cenários do controller agora retornam HTTP 200, sem provisionamento, reload
ou troca de identidade/storage nos casos testados. As gravações são só no mock.

Oito casos de integração opt-in executaram o encoder no cjson real, validando
lista vazia, objeto vazio legado, null/false/string e objeto não vazio não
apagados, URL com caracteres escapados, idempotência e preservação da tabela
Lua de origem. O teste não acessa chaves de sessões reais.

Compilação runtime TypeScript e verificação do grafo Zapo-only passaram, assim
como `npm run lint`, geração OpenAPI/Postman e validação documental (69 páginas,
182 caminhos, 230 operações). Suíte completa concluída: **528 suítes e 5.697
testes passaram**, seis suítes e 46 testes ignorados, zero falhas (534 suítes /
5.743 testes no total, aproximadamente 232 segundos). O teste cjson opt-in foi
habilitado contra o container DEV via `SESSION_CONFIG_JSON_TEST_CONTAINER` e
`SESSION_STORAGE_PROVISION_TEST_CONFIRM=dev-isolated-keys`; não foi habilitada
integração de escrita em chaves reais. Não confundir os 85 testes anteriores
com essa validação final do ajuste.

Guias PT/EN e contrato dos erros de `/register` atualizados. Nota de inclusão na
próxima imagem: `docs/releases/4.0.52.md`. Na conclusão da correção, antes da
autorização posterior de release, não havia tag/imagem publicada e a 4.0.51 não foi regravada.
É necessário incluir as fontes e atualizar web/workers quando a release for
publicada. Continuam pendentes a instalação e a confirmação no ambiente do
cliente; não se declarou resolvido em produção. Sem novos temporários próprios
fora dos testes, sem commit/push ou deploy nesta etapa.
