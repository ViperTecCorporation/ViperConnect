# ViperConnect 4.0.45 — Zapo, contatos ERP e telefonia integrada

> Não aplicar esta tag: a validação integrada bloqueou a imagem unificada
> antes da publicação por uma corrida no histórico JSON do VoIP. A versão
> corrigida é a [4.0.46](release-4.0.46.md), com VoIP 0.1.74. O restante deste
> documento preserva o inventário e a preparação histórica da 4.0.45.

Imagem unificada: `ghcr.io/viperteccorporation/viperconnect:4.0.45`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.45`.
VoIP **0.1.73**, fixado em `6efb7ccdcaf8fb8dab32698be134c2d3823f4fc7`;
Zapo **1.12.2**; plugin VoIP **1.0.0-viper.7**; stores Redis **1.3.0** e
SQLite **1.2.0**. A publicação não altera produção; o operador fará a aplicação.

## Conteúdo incorporado

- Zapo 1.12.2: áudio/Lottie em figurinhas, contexto/citação/expiração em
  envelopes e tratamento de `sender_drop` sem reenvio inadequado. A versão Web
  padrão segue `WA_VERSION` do SDK (`2.3000.1055156383`), mantendo os overrides
  sessão → `ZAPO_WEB_VERSION` → SDK e recovery 405 ativo para Web. Mobile
  Primary mantém sua política/versão persistida.
- Figurinha recebida com áudio gera uma mensagem `sticker` com componente
  `sticker.audio`; mídia separada, IDs estáveis, fallback explícito e sem
  duplicar a bolha. **Envio combinado fica pendente para versão futura.**
- Contagem canônica de contatos do cache no painel/API e replicação aditiva
  de contatos para o ViperERP: capabilities, leitura exata e snapshot/delta
  SQLite por journal. O GET antigo mantém seus contadores; o delta não faz
  SCAN/COUNT integral por página e não transforma LID em telefone. Outbound/CAS
  remoto e delta Redis continuam não suportados. Contrato:
  [ViperERP](vipererp-contacts-sync-contract.md).
- Backup SQLite isolado em worker thread, fila serial e verificação de arquivo
  fora do event loop principal. Preserva readback por streaming e esquema de
  backup/restauração; não carrega o banco inteiro só para upload/readback.
- VoIP: chamadas internas SIP/UDP ↔ WebRTC, transferência cega, uma gravação
  através das transferências e barreiras de manutenção. O webhook por empresa
  informa a gravação interna; ViperChat busca o arquivo autenticado e o mantém
  na telefonia/histórico, sem inventar conversa WhatsApp de ramal. Exige modo de
  artefatos `webhook`; legado por linha não atende esse caso sem linha.

O build da imagem final executa `check-integrated-runtime.mjs`: verifica SDK
instalado contra o pin, revisão VoIP imutável, política Web e presença dos
módulos de chamadas internas, gravação, contatos e backup em thread. Não abre
sessões reais durante a verificação. A imagem não contém atualizações dos apps.

## Hostpaths ativos: conferência somente leitura em 29/11/2026

Inventariados **12 bind mounts de código** no worker Zapo. Web, broker, vídeo e
VoIP não tinham bind mounts de código. Os volumes de dados são independentes.

| Arquivos ativos | Comparação com o build da release |
| --- | --- |
| `defaults.js`, `zapo_sdk_recovery.js`, `session_storage/lifecycle_transition.js` | SHA-256 idêntico |
| `session_storage/backup_reader.js`, `backup.js`, `backup_sqlite_executor.js`, `backup_sqlite_worker.js` | SHA-256 idêntico |
| Plugin `dist/call/WaCallMediaSession.js` e `dist/esm/call/WaCallMediaSession.js` | SHA-256 idêntico |
| `client_zapo.js` | Sem as duas linhas aditivas de sticker com áudio, SHA-256 idêntico ao hostpath |
| `session_storage/runtime.js` | Sem as duas novas consultas de contatos ERP, SHA-256 idêntico ao hostpath; backup em thread preservado |
| `zapo_connection_policy.js` | Funções de normalização/resolução equivalentes; única mudança funcional intencional é o padrão de versão seguir o SDK |

Portanto as correções dos overlays observados estão incorporadas no código
usado no build; a versão nova não deve continuar sendo sobreposta por esses
arquivos antigos. A comparação não é promessa de ausência de bugs nem
homologação física de todas as chamadas.

## Aplicação pelo operador

1. Aguarde os workflows de VoIP, imagem unificada e docs terminarem com sucesso.
2. Em janela sem chamadas, migração, backup ou restore ativos, mantenha backup
   e configuração anterior para rollback. Atualize os serviços da stack para a
   mesma tag **4.0.45**; docs para sua imagem/tag correspondente.
3. Retire **somente os 12 overlays de código** acima do worker Zapo, de forma
   coordenada com a imagem nova. Preserve `unoapi_zapo-sessions` e o volume VoIP,
   credenciais, configurações e todos os volumes de dados. Não execute `down -v`.
4. Confira versão/revisão do VoIP, sessões, filas, contagem/delta de contatos e
   gravações. Valide ligações SIP ↔ WebRTC, transferência e gravação interna
   audível. Confira entrega de `call.artifacts.updated` e player no ViperChat.
5. Observe erros 405, timeouts, mídia/webhooks, uso de RAM/CPU e tarefas de backup.
   O agente separado de controle/logs do painel ainda exige sua configuração;
   publicar a imagem não o instala automaticamente.

O ensaio opcional de mídia RTP/Opus tem falha conhecida de teardown no addon
libwebrtc e não é declarado integralmente aprovado. Homologação física e
recebimento de figurinha real com áudio continuam pendentes. Nenhum restart,
deploy ou envio WhatsApp real foi feito para publicar esta versão.

## Validação desta compilação

- ViperConnect: lint, build e validação de documentação aprovados; 492 suítes
  e 5.156 testes aprovados, 5 suítes/42 testes ignorados pelos gates existentes.
- VoIP 0.1.73: typecheck, build e suíte automatizada aprovados localmente;
  job de testes Linux/FFmpeg aprovado no workflow da tag.
- Relatórios conferidos no código: a central oferece reproduzir/baixar e o
  ViperChat oferece player/download autenticado no relatório do administrador.
  Isso não substitui homologar a entrega real do áudio após a atualização.
