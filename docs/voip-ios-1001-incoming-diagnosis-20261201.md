# Diagnóstico: entrada no iOS/1001 — 01/12/2026

## Atualização: novo pacote autorizado

Após autorização explícita, o SDK foi reconstruído a partir do commit
`c055e4028795bd05f55691f83df1c2d97a4f6a4b`, com todos os patches versionados.
O novo Archive `4.16.14 (4161405)` foi compilado, assinado, validado pela
Apple (`Validated App`) e enviado (`Upload succeeded`, `Uploaded App`,
`EXPORT SUCCEEDED`, exit 0). A Apple confirmou o início do processamento;
disponibilidade no TestFlight/revisão externa ainda não foi comprovada.

A biblioteca iPhoneOS tem SHA-256
`30a521795c10fd5b72213555ef45b1da72db9161ed709e60e6d270ce39103366`.
O dSYM e o executável final coincidem no UUID
`C9E904BD-3B67-33AC-A1B9-31E012651A4D` e contêm `_mapped_receive`.
Assinatura, App Groups, APNs de produção e exportação não restrita a testes
internos foram conferidos. Nenhum backend/serviço de produção foi alterado.

Uma nova chamada sintética de entrada com esse SDK, isolada das contas reais,
passou com `200`, DTLS seguro, 11 pacotes RTP recebidos, zero erros e BYE.
Regressões C/Swift e TURN autenticado passaram. O smoke completo da interface
no simulador não foi aprovado: a sessão existente apresentou falha de
inicialização, sem causa confirmada nesta entrega. Os dados foram preservados;
isso não foi tratado como uma validação completa do aplicativo.

O reteste no iPhone físico/1001, inclusive CallKit e áudio humano, continua
pendente. Não declarar a ocorrência de produção resolvida somente pelo upload.
O Archive está em
`/Users/rodrgo/Library/Developer/Xcode/Archives/2026-12-01/ViperChat-4161405-20261201.xcarchive`.
As seções abaixo preservam o diagnóstico anterior à recompilação.

## Resultado e limite

Foi confirmada uma regressão de **empacotamento do motor SIP do iOS**:
o Archive distribuído como build `4161404` incorpora a biblioteca anterior
à correção de recepção TURN em sockets dual-stack. O fonte atual já contém
essa correção, mas sincronizar Swift/Vue e aumentar o build não atualizou
automaticamente a biblioteca estática opcional.

É uma causa concreta compatível com o padrão observado nas entradas:
`180` seguido de `486` aproximadamente 2,3 segundos depois, sem `200`,
DTLS ou RTP. Não houve nova chamada em aparelho nesta investigação;
a causalidade de cada ocorrência individual não foi instrumentada no iPhone.
Não declarar o incidente resolvido antes do novo pacote e do reteste real.

## Produção: observado

- Saída iOS/1001 → Android/1010 funcionou: chamada `e919f2ea4c9627ea`,
  início `2026-12-01T07:14:45Z`, resposta `200`, ICE conectado e mídia segura.
- Entrada SIP/1005 → iOS/1001 repetidamente retornou `486` antes de `200`.
  O comportamento persistiu com o webphone do 1001 desconectado: concorrência
  Web/iOS não explica, sozinha, o incidente.
- Exemplo `pfMhmoSKKOthjd3mxMtTteELOKRGtmkgR4NB`: `180` às
  `07:09:11.823Z`; `486` às `07:09:14.167Z`; ponte ICE permaneceu `new`.
- Registro/bootstrap e resolução autenticada da oferta responderam com sucesso.
  `native_setup=1.4161404.2.7.16.0.1496` indica fase registrada, estágio de
  inicialização concluída e código zero. O número 16 é estágio, não errno.
- Uma chamada atendida depois no Web não comprova sucesso da perna iOS.

## Prova no pacote Apple

Projeto examinado no Mac:
`/Users/rodrgo/Developer/ViperChat-release-4161404-20261130`.

Archive:
`/Users/rodrgo/Library/Developer/Xcode/Archives/2026-11-30/ViperChat-4161404-20261130.xcarchive`.

O UUID do executável e de seu dSYM coincide:
`0CEEC686-A8EF-3FFF-89DA-3274A3B36839` (arm64). O dSYM desse executável
contém `_mapped_send`, mas não `_mapped_receive`.

SHA-256 de `ios/App/NativeSip/iphoneos/libViperNativeSip.a` usado no projeto:
`0b740f11d08af3462bfe441f95b75f553f999182b119528d735660354b7bb737`.
É byte a byte a biblioteca antiga, de 12/11, preservada em
`.viperchat-handover-20261112.e5tftu/iphoneos/libViperNativeSip.a`.

O pacote corrigido de referência `turn-fix-4161306/iphoneos` tem hash
`a3351776bfde97e77696dc704bda3c9cb2379085d5ac88bd65506e7828870a20`
e contém `_mapped_receive`. O pacote posterior `peer-cue.XLeCqi/iphoneos`
tem hash `f15968eb483e0a9c896fef7c6775da92b84ff996b226316482b0c14824293925`.
Nenhum desses dois é o motor empacotado na 4161404.

A biblioteca de simulador da 4161404 também coincide com o baseline antigo:
`6299cd1fc35004d777be381d4c54cd6297a916f36d1b284dfbb3b2d7194f172b`.

## Mecanismo e teste repetido nesta investigação

O socket IPv6 dual-stack recebe respostas IPv4 como `::ffff:a.b.c.d`.
A versão antiga converte o destino ao enviar, mas não normaliza a origem
recebida antes de TURN/STUN. O cliente TURN exige o mesmo endereço/família
e ignora a resposta; o gathering pode falhar antes de `CALL_INCOMING`.
O Baresip pode então fechar a sessão não atendida com `486`.

Executados os probes existentes `turn-mapped-baseline` e
`turn-fix-4161306/turn-mapped-fixed` no runtime iOS Simulator, sem conta,
SIP de produção, microfone, chamadas reais ou arquivos novos:

- Baseline: controles IPv4/IPv6 aprovados; dual-stack recebeu três respostas
  mapped, nenhuma autenticação, `allocated=0`, timeout local `60`.
  O exit zero significa que o teste reproduziu o defeito esperado, não sucesso TURN.
- Corrigido: dual-stack autenticou, `allocated=1`, `error=0`.
  Integridade incorreta, porta de servidor diferente e representações não
  equivalentes continuaram rejeitadas; todos os controles passaram.

Esses probes verificam o adaptador e TURN local; não equivalem a nova chamada
com áudio, CallKit ou push físico. A reprodução completa histórica está em
`native/voip-engine/tests/turn-dual-stack.md` no ViperChat.

## Correção necessária — não aplicada nesta auditoria

1. Recompilar o SDK nativo a partir do commit atual e de **todos** os patches
   versionados, para iPhoneOS e Simulator; não apenas copiar outro SDK antigo.
2. Exigir manifesto de procedência: commit do wrapper, revisões upstream,
   hashes dos patches, plataforma/toolchain e hash da biblioteca empacotada.
   Conferir o binário final/Archive, além dos fontes Swift e assets Vue.
3. Criar novo número de build, validar/assinar e distribuir somente mediante
   autorização. Uma atualização só do servidor não substitui o motor do app.
4. Retestar entrada SIP → iOS e Android → iOS, Web desconectado/conectado,
   primeiro/segundo plano, tela bloqueada, Wi-Fi/4G, áudio e encerramento.

## Achados separados

- Tentativas Android/1010 → 1001 criaram intenções no ViperChat, mas não
  chegaram como INVITE ao serviço VoIP. Não atribuir essas tentativas a uma
  recusa do iPhone. O trace Android mostra fim local antes de mídia.
- Android descarta `native_error` na allowlist do transporte e depois perde
  `reason`/`code` ao concluir a chamada. Isso pode produzir histórico
  `awaiting_confirmation` para um erro local. Ainda falta o erro original
  dessas tentativas; não inventar seu valor.
- O transporte Swift reduz `commandResult` a Bool e pode perder a causa de
  uma falha de comando. É uma lacuna diagnóstica, não prova de erro em `answer`.
- O SDK Android local tem hash
  `bd1f898f59c027d38318ef540e50d142c06fd972c01192a2ac666bd550b39c9a`,
  igual ao pacote `peer-cue.XLeCqi/android-arm64`, diferente do baseline iOS.
  Isso não prova que toda tentativa Android esteja correta nem substitui
  conferência do binário em execução.

Não houve alteração de código executável, instalação, publicação, reinício,
mudança em RB/Coturn, escrita em bancos ou exclusão de arquivos. As únicas
novas alterações desta etapa são este relatório de diagnóstico.
