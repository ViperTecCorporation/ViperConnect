# Direções por vínculo ramal/grupo — validação DEV

Implementado no backend VoIP e nos dois editores do painel (grupo e ramal).
Entrada e saída externas são independentes em cada vínculo; vínculos legados
mantêm ambos habilitados. Internas e transferências explícitas continuam
independentes dos grupos, restritas à mesma empresa. O backend filtra vínculos
de outras empresas mesmo quando o cadastro recebido está inconsistente.

## Validações

- VoIP: typecheck/build aprovados; suíte completa com concorrência 2:
  **578 testes, 571 aprovados, zero falhas, 7 opcionais não executados**.
- Frontend/controlador: **60 testes aprovados**, quatro suítes.
- Matriz: somente saída, somente entrada, ambos desligados, grupos sobrepostos
  com permissões/pesos diferentes, concessão alternativa, prefixo manual,
  seleção explícita de linha com ramal, exceção direta de entrada, segurança do
  atendimento básico e vínculos cruzados entre empresas.
- Gateways SIP/UDP e SIP/WebRTC: chamadas internas e transferências entre grupos
  separados da mesma empresa, com direções externas desligadas. Testes sintéticos
  de sinalização, portas PCM, gravação e encerramento, sem ligação externa real.
- HTTP/SQLite em contêiner Linux isolado, somente tmpfs, sem sessões WhatsApp:
  bootstrap limpo, saída sem toque automático, bloqueio de saída desativada,
  internas nos dois sentidos, isolamento de empresa e persistência dos flags.
  O smoke não afirma chamada WhatsApp real: a bridge está ausente por construção.
- Navegador pelo Playwright CLI, usando os arquivos reais do DEV com APIs
  interceptadas e dados sintéticos: grupo salva `{inbound:false,outbound:true}`;
  editor do ramal reapresenta esses valores e salva ambos falsos; o grupo então
  reapresenta ambos falsos e salva `{inbound:true,outbound:false}`. Remover membro
  oculta/desabilita os controles; recolocar preserva as escolhas na edição.
- Desktop 1365x900 e mobile 390x844: capturas verificadas. No mobile, largura do
  documento = largura da viewport (390), sem overflow horizontal. Lista de membros
  foi colocada no fluxo do formulário para não cobrir o botão Salvar quando aberta.
  Capturas locais: `output/playwright/group-directions-20261202/`.
- OpenAPI, JSON, Postman e referência sincronizados; documentação PT/EN validada:
  69 páginas, 181 caminhos e 229 operações. `git diff --check` sem erros.

## DEV entregue

Imagem local `viperconnect-voip-lab:group-directions-dev-20261202`, fixada no ENV
externo do laboratório. ID/digest Docker local:
`sha256:9001ec66ad0460ce18119c4062a7eb0b32c53f75e1417a4787b05dd325f8388b`.
O contêiner está saudável, com o volume original preservado. Hash do módulo de
permissões no contêiner igual ao build local:
`ef1fb7fcdafa57a3b8b38ae8e8185087b998acc07a7681423b7fd6d8d621504a`.
Proxy ViperConnect `/admin/voip/bootstrap`: HTTP 200, nove ramais existentes,
zero empresas sintéticas persistidas no DEV compartilhado. Novo módulo do painel
servido com HTTP 200. Watcher continuou parado; compilação/publicação local dos
arquivos estáticos foi feita sem ligá-lo, evitando a pressão de memória anterior.

Sem mudança em produção, commit, push, tag ou publicação de imagem externa.
Homologação com aparelhos físicos/WhatsApp real permanece pendente. Não é
necessário recompilar Android/iOS para esses controles centrais.

## Limpeza e evidência preservada

Contêiner smoke removido, junto com os dados sintéticos em tmpfs. Navegador QA
fechado. Uma cópia estática temporária criada no `/tmp` do Web também foi removida.
Imagens DEV, scripts de smoke e capturas são entregáveis preservados.

A política do ambiente bloqueou a remoção da pasta de snapshots/logs abaixo
(14 arquivos, **91.136 bytes**). Não houve outra tentativa por método alternativo:
`C:\Users\caita\AppData\Local\Temp\viperconnect-group-directions-20261202`.

Após esse bloqueio, a limpeza foi interrompida. Permaneceram também oito pastas
de JSONs sintéticos dos testes, total **20.912 bytes**, com processos encerrados,
sob `C:\Users\caita\AppData\Local\Temp`:

```text
viperconnect-voip-test-185176
viperconnect-voip-test-246180
viperconnect-voip-test-270104
viperconnect-voip-test-273572
viperconnect-voip-test-276388
viperconnect-voip-test-281596
viperconnect-voip-test-283112
viperconnect-voip-test-286112
```

São temporários regeneráveis; não foi removido nenhum volume, configuração,
gravação ou dado real. Temporários bloqueados de tarefas anteriores não foram
tocados nem incluídos nesses totais.
