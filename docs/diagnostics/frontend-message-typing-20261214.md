# Diagnóstico de digitação no frontend — 14/12/2026

## Escopo e ambiente

Teste em navegador Chromium via Playwright CLI, importando os módulos reais compilados de `ViperConnectApp` e `SessionMessagesPanel`, com o CSS real do checkout. APIs e socket exclusivamente sintéticos, servidos em loopback. Não foram usados tokens reais nem enviados comandos a WhatsApp, filas ou produção. Zero requisições de escrita ao adapter sintético.

Larguras testadas: desktop 1440 px e mobile 390 px, altura 900 px. Mobile significa viewport em Chromium desktop, não validação em aparelho físico ou Safari/iOS. O teste identifica defeitos atuais; não determina em qual commit foram introduzidos.

## Resultados reproduzidos

| Fluxo | Resultado |
| --- | --- |
| Nova conversa, preencher telefone e receber `messages:changed` com status | Em ambas as larguras, `5511000000999` passou a vazio e o campo perdeu foco. Identificador exclusivamente sintético. |
| Digitar `Olá, ação e atenção à mensagem.` em quatro trechos, com evento entre trechos | Texto completo e acentos preservados em ambas as larguras. Não reproduzimos apagamento em toda tecla na digitação simples. |
| Selecionar os oito primeiros caracteres de `Mensagem teste antes da atualização`, receber evento e digitar `Teste` | Seleção `[0,8,backward]` virou `[0,0,forward]`. Resultado incorreto: `TesteMensagem teste antes da atualização`, em vez de substituir `Mensagem`. Reproduzido em ambas as larguras. |
| Re-renderização externa por `ViperConnectApp.render()` com mensagem em edição | Texto permaneceu, mas o editor perdeu foco nas duas larguras. Invocação controlada do render real; não foi demonstrado que esse render ocorre a cada tecla ou a cada segundo. |
| Mobile: escrever, tocar Voltar às conversas e reabrir o mesmo contato | Rascunho voltou vazio. |

Os únicos erros de console foram 404 dos recursos de marca/favicon ausentes no servidor sintético; os módulos e estilos necessários carregaram. Não foram testados envio real, anexos, composição IME ou teclado físico de telefone.

## Causas no código

- `frontend/features/session_messages.ts`: `paint()` substitui todo o HTML do painel. O telefone `data-chat-recipient` não possui estado atualizado no evento `input`, valor renderizado nem chave `data-chat-input` para restauração. Qualquer repaint elimina esse valor.
- A restauração usa apenas `selectionStart` e `setSelectionRange(position, position)`, descartando `selectionEnd` e `selectionDirection`.
- A ação `back` limpa `selected` antes de salvar o rascunho da conversa. Ao reabrir, `select()` salva o texto sob a chave vazia e carrega o rascunho inexistente da conversa original.
- `frontend/app.ts`: o render externo remove o painel da árvore antes de `mount()` reinseri-lo. O conteúdo pode sobreviver no nó reaproveitado, mas não o foco ativo.

## Correção aplicada após autorização

1. `session_messages_dom.ts` atualiza apenas regiões de exibição. Campos de edição permanecem conectados durante eventos de histórico/status/fotos; foco, seleção completa e scroll do campo são preservados. O render externo restaura o campo original e aguarda o fim de composição IME.
2. Destinatário salvo como estado do formulário e limpo na troca/saída de sessão ou revogação. Sem persistência em localStorage.
3. Rascunho salvo por conversa antes de voltar/navegar, sem entrada com chave vazia. Envio limpa o rascunho submetido, mas o aceite tardio não apaga o próximo texto digitado. Anexo e citação não são restaurados ao voltar.
4. Seis novos casos unitários e roteiro real de navegador versionado em `scripts/browser-tests/`, incluindo servidor isolado e instruções de reprodução.

Validação após correção: build frontend e lint focado passaram; 61 suítes frontend / 654 testes passaram, incluindo 32 testes focados em mensagens. Documentação PT/EN atualizada; validador aprovou 69 páginas, 182 caminhos e 230 operações, sem mudança de API. A matriz Playwright passou em 1440 e 390 px, verificando preservação do destinatário após dez eventos, resposta tardia da busca, nós de edição idênticos e conectados, digitação com acentos, histórico recebido, seleção e substituição correta, render externo, composição sintética, retorno à conversa, envio exclusivamente mockado, novo rascunho durante aceite pendente, revogação e troca de sessão. A composição foi simulada com eventos DOM, não teclado/IME físico.

Sem push, publicação, restart de serviços, envio real ou deploy. Alterações anteriores do checkout foram preservadas; o commit desta correção deve excluir a exclusão SQLite e o catálogo de erros de contatos ainda pendentes. A imagem recompila os artefatos frontend no estágio builder; qualquer artefato incluído no commit deve ser gerado exclusivamente das fontes desse commit.

O bundle selecionado para commit foi compilado em memória das 74 fontes frontend
do índice Git, com zero diagnósticos TypeScript e versão de assets
`4.0.51-589a8a7c`. Uma verificação normalizada confirmou que apenas `app.js`,
`session_messages.js` e o novo `session_messages_dom.js` tiveram mudança
semântica; os demais artefatos alterados apenas receberam a nova chave de cache.
O callback SQLite pendente não foi incorporado. A mesma matriz Playwright passou
novamente servindo esses assets diretamente do índice (`--staged`), não do
worktree com alterações extras. Ambos os servidores próprios desta rodada
foram encerrados pelo comando `stop`, assim como a sessão de navegador.

Limpeza pendente por bloqueio de política: `C:\Users\caita\AppData\Local\Temp\vc-typing-20261214-a83d` (aproximadamente 25 KiB de scripts, snapshots e logs sintéticos). O servidor próprio de loopback em `127.0.0.1:50079`, PID verificado `55060`, não aceitou encerramento por stdin, pois a sessão estava com stdin fechado. A tentativa posterior de encerramento validado e remoção do diretório foi integralmente recusada pela política. Não houve tentativa de contornar essa restrição; o servidor pode permanecer ativo. Não contém credenciais nem realiza chamadas reais.
