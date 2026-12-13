# ViperConnect 4.0.46 — imagem unificada corrigida e validada

Imagem: `ghcr.io/viperteccorporation/viperconnect:4.0.46`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.46`.
VoIP **0.1.74**, revisão **3106becc02063c0aa556030540463e1cdbdafb16**;
Zapo **1.12.2**, plugin **1.0.0-viper.7**.

Inclui todas as mudanças preparadas para a [4.0.45](release-4.0.45.md):
sticker com áudio recebido/webhook, atualização do SDK, política Web seguindo
o SDK com overrides e recovery, contagem e delta de contatos ViperERP, backup
SQLite serial em worker thread, chamadas internas SIP/UDP ↔ WebRTC,
transferência cega e gravação de ramais com webhook por empresa.
Envio combinado de sticker com áudio permanece uma pendência documentada.

## Correção que bloqueou a compilação anterior

A validação integrada encontrou uma corrida real no backend opcional `file`
do histórico VoIP: uma leitura concorrente podia pegar o JSON truncado durante
a escrita e colocá-lo em quarentena. A 0.1.74 escreve um temporário privado
no mesmo diretório e só então substitui o arquivo por rename. Falha de escrita
preserva o arquivo anterior e limpa o temporário. SQLite é o padrão e não usa
esse caminho JSON. Não promete transação multi-arquivo ou vários escritores.
Dois testes determinísticos falharam antes e passaram após a correção;
typecheck, build e suíte local VoIP foram aprovados. O CI integrado agora
também exige FFmpeg para validar os encoders, sem ignorá-los por dependência ausente.

Os 5.156 testes ViperConnect (492 suítes) passaram novamente localmente na
4.0.46, com 42 testes/5 suítes ignorados pelos gates existentes. A documentação
foi validada (69 páginas, 181 caminhos, 229 operações) e o build aprovado.
O CI reexecuta a validação e verifica o runtime da imagem final. Não há
reutilização ou movimentação das tags anteriores.

## Hostpaths e aplicação pelo operador

Os **12 overlays de código** conferidos em produção estão incorporados, com
a mesma equivalência documentada no [inventário anterior](release-4.0.45.md#hostpaths-ativos-conferência-somente-leitura-em-29112026).
São `defaults.js`, `client_zapo.js`, `zapo_sdk_recovery.js`,
`zapo_connection_policy.js`, `session_storage/runtime.js`, `lifecycle_transition.js`,
`backup_reader.js`, `backup.js`, `backup_sqlite_executor.js`, `backup_sqlite_worker.js`
e as versões CJS/ESM de `WaCallMediaSession.js` do plugin.

1. Aguarde os workflows de VoIP, imagem unificada e docs concluírem com sucesso.
2. Em janela sem chamadas ou operações de armazenamento, atualize os serviços
   da stack para **4.0.46** e docs para sua imagem/tag correspondente.
3. Retire somente os 12 binds antigos de código do worker Zapo. Preserve os
   volumes `unoapi_zapo-sessions`, `unoapi_viperconnect-voip-data`, Redis,
   credenciais e configurações. Não use `down -v`.
4. Confira versões, sessões, filas, contatos/delta e backup. Homologue SIP ↔
   WebRTC, transferência, gravação audível e evento `call.artifacts.updated`.
5. Com gravação habilitada e artefatos por empresa no modo `webhook`, o áudio
   finalizado fica em **Telefonia → Chamadas e gravações** na central e no
   relatório administrativo do ViperChat, com reprodução/download autenticados.
   O ViperChat mantém sua cópia; ramais não viram conversas WhatsApp fictícias.

O operador fará o deploy: esta publicação não altera produção nem os apps.
O agente de controle/logs do gerenciador exige configuração separada.
Homologação física e sticker real com áudio continuam pendentes; o probe
opcional RTP/Opus ainda tem a limitação conhecida de teardown do addon.
