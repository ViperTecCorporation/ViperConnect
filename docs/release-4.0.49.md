# ViperConnect 4.0.49 — isolamento Noise e recuperação de sessões

> **RETIRADA em 12/12/2026. Não instalar.** O operador confirmou quedas,
> conexão demorada e falha de envio também nesta versão e voltou à 4.0.47.
> Foram removidos a tag Git e os manifestos GHCR de aplicação/documentação,
> incluindo seus aliases. Não havia uma release GitHub 4.0.49 criada.
> Commits e 4.0.47 foram preservados. A VPS não foi alterada pelo agente.
> O texto abaixo registra o conteúdo histórico, não uma recomendação de uso.
> [Comparação da regressão](incident-4.0.47-4.0.49-comparison-20261212.md).

Imagem unificada: `ghcr.io/viperteccorporation/viperconnect:4.0.49`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.49`.
VoIP incorporado **0.1.76**, revisão imutável
`f7b12960dc3dd4b745caf0fe81296aebdfa13679` no workflow normal e manual.
Zapo **1.13.0**, stores Redis/SQLite **1.4.0**, plugin próprio **1.0.0-viper.7**.
As imagens só estão disponíveis após os workflows e manifestos aprovados.

## Retirada da 4.0.48

Após instabilidade de sessões e rollback estabilizado pelo operador, a release
e tag Git `v4.0.48` e a imagem de aplicação 4.0.48 foram excluídas a seu pedido.
O commit/histórico foi preservado. Não reinstalar a 4.0.48 por cache local ou
digest antigo. A documentação histórica é mantida com aviso de retirada.

## Correções incluídas

- Frames decodificados, handlers enfileirados e recibos conservam a sessão/
  geração Noise de origem. Um recibo de handler antigo não é enviado na conexão
  substituta. Reset/close liquida somente tarefas ainda não iniciadas, sem
  multiplicar filas, exceder a concorrência original ou repetir envios.
- A proteção distingue ACK/recibo e IQ result/error de consultas, keepalive e
  mensagens novas. O contexto termina com o handler; timers permanentes não
  ficam presos para sempre à primeira conexão.
- Um breve retorno Online não zera o episódio de falha do watchdog. Isso exige
  30s contínuos de disponibilidade observada; tentativas de recuperação ficam
  espaçadas em pelo menos 60s. Lease, geração e desconexão manual prevalecem.
- `ZAPO_TRANSPORT_DIAGNOSTIC` observa somente eventos SDK exatos, com hash da
  sessão e contadores limitados. Sem stanza, payload, URL, erro bruto, chaves ou
  tokens; um registro por evento/sessão a cada 30s. Não habilita trace global.
- Postinstall revisado para a Zapo 1.13.0 aplica a correção CJS/ESM e falha diante
  de outra versão ou fonte divergente. O checker da imagem exige os quatro
  componentes corrigidos, evitando empacotar o SDK sem o ajuste.
- Mantém todas as mudanças consolidadas da antecessora: RPC compartilhado e
  limitado, cache SELECT limitado, stores/PQ e backups, mídia por stream/ACK,
  WebRTC idempotente e documentação. O VoIP não teve nova mudança de fonte.

## Evidência e limites

Quatro testes ficaram vermelhos no transporte sem patch e verdes com o ajuste.
Há testes de 10.000 frames/overflow, várias gerações, fila/concorrência limitada,
1.000 recibos sem duplicação, CJS/ESM no Node real e preservação de keepalive.
Suíte local: **506 suítes / 5.314 testes aprovados**, zero falhas; os gates
opcionais foram preservados. Runtime/frontend, typecheck, lint e documentação
validados. Ver [relatório técnico](zapo-transport-generation-dev-validation-20261212.md).

O gatilho inicial da instabilidade **ainda não foi comprovado**. A lacuna de
transporte já existia no SDK anterior. No A/B RPC-only, com SQL equivalente e
RabbitMQ/SQLite locais reais, ambas as RPCs concluíram sem falha até 100/s; p95
de 215,55 ms no legado e 3,54 ms no compartilhado. Isso não simula toda a
produção nem exclui disputa indireta de CPU/I/O. Esta versão corrige as falhas
reproduzidas e acrescenta diagnóstico; não é prova de estabilidade de contas reais.

O teste nativo WebRTC opt-in continua não aprovado por falha no teardown nativo
observada anteriormente. Não considerar skip ou build prova de mídia real.

## Implantação pelo operador

Publicação não faz deploy. Preserve Compose/âncoras, volumes, auth, SQLite,
Redis, gravações e backups; não sobreponha o SDK/JavaScript com hostpaths antigos.
Mantenha a versão estável até homologar um canário e acompanhar os novos motivos
de transporte, a RPC e CPU/I/O. Sem apagar sessões, refazer QR ou replay de fila.
Após gerar estado PQ, downgrade de imagem sozinho não garante rollback.

O updater IPv6 do host exige atualização operacional separada; não é aplicado
automaticamente pela imagem. ViperChat, iOS/Android, RB e VPS não são alterados
por esta publicação. Homologação real de sessão, mídia e chamadas é separada.
