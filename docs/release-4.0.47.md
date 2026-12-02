# ViperConnect 4.0.47 — telefonia e estabilidade de entrega

Imagem integrada: `ghcr.io/viperteccorporation/viperconnect:4.0.47`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.47`.
Telefonia incorporada: **VoIP 0.1.75**, revisão
`a3ee99f685a00a644735d415f4a14f8919f8abfa`, fixada no workflow.
SDK Zapo **1.12.2** e plugin **1.0.0-viper.7** permanecem os da 4.0.46.

## Telefonia e painel

- Números de ramal podem se repetir em empresas diferentes; o usuário técnico
  SIP continua único. Discagem, chamadas internas e transferências resolvem o
  número dentro da empresa autenticada. Cadastros legados são preservados.
- Cada vínculo ramal/grupo tem permissões independentes de entrada e saída
  externas, editáveis tanto no grupo quanto no ramal. Ausência dos campos mantém
  ambas habilitadas. Peso só considera vínculos habilitados para entrada.
- Desabilitar entrada de um grupo não bloqueia chamadas internas ou transferências
  explícitas entre grupos da mesma empresa. Não permite comunicação entre empresas.
- Saída sem prefixo respeita a prioridade configurada; seleção explícita de linha
  com um ramal não contorna as permissões desse ramal/grupo.
- Melhorias de Flash/hold, ringback RTP, REFER/Replaces, transferência assistida
  e finalização da origem. Se a origem já desligou e o destino não atende, há uma
  tentativa de retorno, com prazo de 30 segundos e sem ciclo infinito.
- Histórico e gravação da chamada original permanecem vinculados à transferência.
  O contrato inclui `offer.source_released` para origem já encerrada.

O receptor ViperChat deve suportar `offer.source_released` **antes** de atualizar
o VoIP. O checkout de referência `viperchat-voip` no commit `07f52c028` já contém
a validação; isso não comprova a versão instalada em produção. Esta release não
publica nem atualiza os aplicativos Android/iOS ou o ViperChat.

## Filas, identidade e mídia

- Leituras locais de identidade/metadados SQLite usam uma fila durável separada
  por worker, com lista fechada de operações e validação de owner, geração,
  estado e prazo. Escritas/mídia e a fila legada permanecem seriais e compatíveis.
- Cache derivado de contatos deixa de segurar o POST do webhook; fila auxiliar
  limitada a 16 tarefas, sem guardar o payload completo nem alterar blacklist.
- Entregas ao vivo são distribuídas em 16 faixas fixas, com concorrência global
  limitada pelo prefetch configurado. Não há fila por contato; colisões de faixa
  ainda compartilham capacidade. Histórico mantém sua faixa própria.
- Deadline/abort e identificadores de observação acompanham as entregas e retries;
  credenciais de headers configurados não são substituídas por telemetria.
- Webhooks de mídia para ViperChat são recusados antes do POST quando falta o
  objeto/ID necessário, sem inventar mensagem de texto ou um segundo áudio.

ACK/HTTP 200 não é prova de reprodução de mídia. A falha S3 intermitente
`SignatureDoesNotMatch` não é declarada corrigida por estas mudanças.

## Gates locais de release

VoIP: typecheck/build aprovados; 578 testes, 571 aprovados, zero falhas e sete
opcionais não executados neste Windows (o CI Linux exige FFmpeg).
ViperConnect: lint, compilação frontend, runtime emitido com heap 1536 MiB,
grafo Zapo-only, lockfile e runtime mobile aprovados. Documentação regenerada e
validada: 69 páginas, 181 caminhos, 229 operações.

A suíte completa local aprovou 5.196 testes e 498 suítes, com 42 testes/cinco
suítes ignorados pelos gates existentes. Um teste de `--help` do instalador Linux
falhou ao abrir o WSL pelo Jest (exit 4294967295); os outros sete testes do
instalador passaram e a mesma chamada `--help` passou diretamente pelo WSL e por
`spawnSync` do Node. Não foi alterado o produto nem ignorado o teste para mascarar
isso. A publicação só deve ser considerada pronta após o gate Linux do workflow.

## Implantação e limites

Os ajustes de código das versões anteriores e os complementos de isolamento de
identidade/cache descritos nos relatórios de 01/12 estão consolidados nos fontes.
Não reaplicar por cima da nova imagem binds de JavaScript de versões antigas.
Preservar volumes, bancos, credenciais, gravações e backups; nunca usar `down -v`.

Atualizar primeiro o worker dono das sessões e confirmar o consumidor `.identity`,
mantendo o consumidor legado; atualizar então os produtores HTTP/broker. Num
rollback, retornar os produtores à fila legada e drenar a `.identity` antes de
retirar seu consumidor. Não purgar/mover mensagens nem repetir envios como atalho.

Aguardar os workflows desta tag concluírem. O deploy é do operador, em janela
adequada; esta publicação não reinicia produção. Homologar aparelhos reais,
SIP/WebRTC, transferência, gravação audível e recebimento do evento de artefatos.
Os testes sintéticos DEV anteriores estão nos relatórios
[números por empresa](voip-company-numbers-dev-validation-20261202.md) e
[direções por grupo](voip-group-directions-dev-validation-20261202.md).
Validação física completa e sticker real com áudio continuam pendentes; envio
combinado de figurinha+áudio ainda não é suportado.
