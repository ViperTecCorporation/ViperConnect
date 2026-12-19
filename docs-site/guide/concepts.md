---
title: Como a API funciona
description: O modelo mental mínimo para integrar sessões, identidades, mensagens, mídia e webhooks.
---

# Como a API funciona

Você não precisa conhecer a implementação interna para consumir a API. Estes
cinco conceitos explicam o caminho de uma mensagem e evitam a maior parte dos
erros de integração.

## 1. Uma sessão representa uma conta conectada

O valor `{phone}` das rotas identifica a sessão que envia ou recebe tráfego.
Ele não é necessariamente o destinatário da mensagem.

```http
POST /v15.0/{session}/messages
```

- `{session}`: conta conectada na sua instalação;
- `to`: conversa de destino;
- `version`: versão do contrato HTTP, mantida para compatibilidade.

### Versão WhatsApp e reconexão

A versão inicial do protocolo WhatsApp Web segue esta prioridade:
valor da sessão no Manager → `ZAPO_WEB_VERSION` do worker → `WA_VERSION` do SDK
Zapo instalado. Campo vazio no Manager herda o worker; ENV ausente/vazia herda
o SDK. Na Zapo 1.14.0, esse padrão é `2.3000.1055156383`; atualizar a dependência
atualiza o padrão sem editar outra revisão no ViperConnect e sem consulta de
rede a cada conexão. Overrides já salvos não são apagados: para seguir o SDK,
deixe tanto o campo da sessão quanto a ENV vazios. Não é a versão `4.x` do
produto nem o prefixo HTTP `v15.0`.

`recoverFromClientTooOld:true` permite à Zapo buscar a versão atual em
`https://web.whatsapp.com/sw.js` somente após `405/failure_client_too_old` e
reconectar o mesmo cliente. O override é de uma tentativa, não é salvo no
Manager/ENV/credenciais; uma nova instância começa com a versão configurada.
Portanto a versão manual é inicial, não um pin absoluto. Não garante aceitação
futura do protocolo nem resolve falha de rede ou parsing da fonte.

O ViperConnect mantém a lease e a geração durante uma janela de até 45s, com
uma tentativa SDK de conexão por janela, sem criar outro cliente em paralelo.
Toda conexão passa por revalidação de posse, configuração e estado do storage.
Desconexão manual, logout, migração ou perda da lease impedem uma recuperação
atrasada de reabrir o socket. Se não voltar, descarta o cliente pelo fluxo
normal e espera ao menos 60s antes da próxima tentativa. O fetch SDK pendente
pode terminar, mas não ganha autorização para conectar um cliente descartado.

No ajuste em DEV após a retirada da 4.0.49, eventos 405 repetidos compartilham
uma busca por cliente. Antes de aplicar a revisão retornada, o adapter exige
o mesmo cliente/geração e o mesmo episódio de recuperação ainda vigente; uma
resposta atrasada não muda a revisão de um cliente cancelado nem usa a permissão
de um episódio posterior. Esse guard por instância valida os hooks auditados
da Zapo e falha com `zapo_sdk_recovery_unsupported_runtime` se forem removidos,
sem alterar o protótipo global ou desligar a recuperação oficial.

Chamadas concorrentes de bind/envio para uma sessão compartilham também sua
inicialização pendente: o cache não libera um cliente antes de `connect()`
terminar. Sessões diferentes mantêm inicialização, versão e perfil isolados.
São correções testadas em DEV, não homologação de dez contas reais em produção.

Salvar a versão no Manager usa o fluxo de recarga existente e pode reconectar
a sessão/interromper chamadas; sucesso HTTP não confirma Online. Só Web aceita
override (3–5 partes numéricas, até 54 caracteres); inválido é rejeitado, sem
fallback silencioso. `ZAPO_CONNECTION_POLICY` registra versão inicial e dono.
Mobile Primary mantém `deviceInfo.appVersion` e sua política anterior, sem ENV
Web nem recuperação Android automática sobre credenciais iOS. Esse erro não
autoriza apagar credenciais, SQLite ou refazer QR.

### Isolamento e diagnóstico do transporte

A 4.0.50 acrescenta uma etapa limitada de classificação antes da fila de
handlers. Respostas IQ `result/error` que correspondem a uma consulta pendente
da conexão atual não aguardam atrás de tarefas de chaves PQ/status que dependem
dessas mesmas respostas. As demais stanzas seguem pelo pipeline normal, com
ACKs e criptografia preservados; não aumenta os oito slots de negócio nem
desliga PQ. Geração e sessão Noise são conferidas antes e depois do decode.
O classificador executa uma tarefa por vez; as duas filas compartilham 4096
créditos de espera. O probe aceita até 256 KiB de entrada e 2 MiB após inflate;
o cache limita a 8 MiB os bytes de stanzas retidos, não o RSS/heap total.
Frames maiores, `inflateFrame` customizado ou filtros de stanza registrados
mantêm o caminho original; a garantia de passagem prioritária não cobre esses
casos. O cache cheio não bloqueia probes de IQ, apenas pode exigir novo decode
normal de uma mensagem. Close limpa pendências sem zerar tarefas já ativas.

Uma conta pode habilitar Signal PQ pelas flags WhatsApp, independentemente
de Noise PQ. A conta real do canário tinha PQ desligado; o caminho ligado foi
exercitado apenas com servidor sintético. Liveness corrigida não significa
garantia nova de drain PQ em migração/backup ou homologação de todas as contas.

Na 4.0.49, o worker isola tarefas de recebimento pela
conexão Noise que as originou. Trabalho ainda enfileirado/decodificado de uma
conexão descartada não é executado pela nova. Um handler já iniciado não pode
enviar seu recibo pela conexão substituta. Não há replay automático de envios;
a redelivery de entrada e a deduplicação existentes continuam responsáveis pela
retomada. Credenciais, dados persistentes, certificados e protocolo PQ não são
alterados. A correção Node foi revisada nas distribuições CJS/ESM da Zapo 1.13.0 e 1.14.0;
uma versão SDK diferente exige revisão e a instalação falha explicitamente.

O watchdog continua observando o estado local a cada 15s, sem pings adicionais.
Breves retornos online não zeram o episódio de falha: isso exige 30s contínuos
de disponibilidade observada. Uma nova observação offline após 60s do episódio
permite recuperar somente a sessão afetada, pelo fluxo de lease/backoff existente.
Tentativas do watchdog ficam espaçadas por pelo menos 60s. Desconexão manual,
perda de posse e mudança de geração continuam prevalecendo.

`ZAPO_TRANSPORT_DIAGNOSTIC` registra uma lista fixa de eventos: falha de decode/
handshake Noise, saturação de fila, keepalive, abertura ou fechamento de socket.
Inclui hash de sessão e contadores numéricos limitados, nunca stanza, conteúdo,
URL, erro bruto, token ou chave. O limite é um registro por evento/sessão a cada
30s, com contagem das repetições suprimidas; não habilita trace global.

O diagnóstico também distingue `SOCKET_OPEN_START`, `NOISE_START` e
`NOISE_READY`. Quando há etapas correspondentes na mesma tentativa, inclui
`socketElapsedMs` e `noiseElapsedMs`; contexto/URL/chaves do SDK não são
copiados. Esses tempos incluem atrasos de processamento do worker: não são uma
medida isolada da latência da rede nem prova de falha IPv4/IPv6.

Esse ajuste não comprova o gatilho inicial da instabilidade relatada na 4.0.48.
RPC e SDK mudaram juntos; laboratório RPC e testes de reconexão não equivalem
à homologação de contas reais. As versões 4.0.48 e 4.0.49 foram retiradas;
não instale a 49 como correção homologada. A sucessora exige um canário
autorizado antes da promoção. O histórico de commits foi preservado.

## 2. O token autentica a instalação

Envie o token em todas as rotas protegidas:

```http
Authorization: Bearer SEU_TOKEN
```

Não coloque tokens em query string, logs ou exemplos públicos. Na
[API interativa](/api-reference), URL e token podem ser alterados localmente
para testar a sua instalação.

## 3. Uma pessoa pode ter mais de uma forma de identidade

O número de telefone é útil para apresentação e compatibilidade. Quando
disponível, `user_id` contém a identidade canônica. `username` é um alias
opcional e nunca substitui sozinho uma identidade resolvida.

Ao enviar, informe tudo o que sua aplicação já conhece:

```json
{
  "to": "5511912008012",
  "user_id": "273877414502425@lid",
  "username": "maria",
  "type": "text",
  "text": { "body": "Olá" }
}
```

A ordem prática é: `user_id` válido, cache local de identidade e, somente
quando necessário, resolução na rede. Veja [Identidades e contatos](/guide/contacts).

## 4. Aceite do envio e entrega são momentos diferentes

O HTTP `200` de `/messages` confirma que a solicitação foi aceita. O estado
final é assíncrono e chega no webhook.

| Momento | Onde observar | O que significa |
| --- | --- | --- |
| solicitação aceita | resposta HTTP | payload válido e envio iniciado |
| enviada | `statuses[].status = sent` | mensagem publicada |
| entregue | `delivered` | chegou ao dispositivo de destino |
| lida ou reproduzida | `read` ou `played` | confirmação do destinatário |
| falha | `failed` com `errors[]` | erro final que deve ser registrado |

Por isso, salve o ID retornado e correlacione-o com os status posteriores.

## 5. Mídia tem origem, persistência e download

No envio, use exatamente uma origem por mídia:

- `link`: a API busca uma URL acessível;
- `id`: reutiliza uma mídia conhecida;
- `base64`: extensão ViperConnect para enviar bytes diretamente.

Quando a Uno persiste uma mídia recebida, o webhook mantém `id` e `url` por
compatibilidade. Consumidores novos devem preferir o `id` e a rota de download
da própria API, evitando dependência direta do bucket.

## O fluxo completo

```text
cliente HTTP
   | autentica, registra e envia
   v
ViperConnect API -> fila -> worker da sessão -> rede
   ^                                         |
   | webhook normalizado                     | eventos e confirmações
   +-----------------------------------------+
```

Trabalho pesado, como preparação de vídeo, pode usar worker dedicado sem
bloquear mensagens comuns. Valkey mantém estado e índices; RabbitMQ transporta
jobs e retries.

## Contrato compatível e extensões

Os payloads principais seguem o formato compatível com Cloud API. Recursos
específicos do ViperConnect, como mídia Base64, são identificados como extensão
e não alteram os formatos existentes por URL ou ID.

Use os guias para aprender o fluxo e a [referência interativa](/api-reference)
para conferir campos, schemas, exemplos e respostas de cada operação.

