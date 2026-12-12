# ViperConnect 4.0.48 — Zapo 1.13, RPC e atendimento WebRTC

> **RETIRADA em 12/12/2026. Não instalar.** Após instabilidade de sessões em
> produção, o operador estabilizou com rollback para 4.0.47. A release/tag Git
> e a imagem de aplicação 4.0.48 foram excluídas a pedido do operador. O histórico
> abaixo é preservado como evidência, não como recomendação. A sucessora é a
> [4.0.49](release-4.0.49.md), cuja homologação real continua separada do build.

Imagem unificada: `ghcr.io/viperteccorporation/viperconnect:4.0.48`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.48`.
VoIP incorporado: **0.1.76**, revisão imutável
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`, fixada no workflow padrão e manual.
SDK **zapo-js 1.13.0**, stores **Redis/SQLite 1.4.0**, plugin próprio
**1.0.0-viper.7**, preservado. Os artefatos só estão publicados após sucesso
dos workflows/manifestos; este documento não comprova instalação na VPS.

## Alterações consolidadas

- RPC passa a reutilizar um canal/fila exclusiva de resposta por geração,
  com correlation ID, confirmações, backpressure, quotas e limpeza. Padrões por
  processo: 64 pendências, oito por escopo e 16 MiB de buffers; reserva de oito
  posições para identidade. Leituras iguais compartilham somente trabalho em
  andamento, sem cache de mídia/resultados completos. Escrita de resultado
  incerto não é repetida automaticamente. Filas de negócio permanecem compatíveis.
- SQLite reutiliza até 16 SELECTs pequenos por conexão; writes/BLOBs e bindings
  grandes ficam fora do cache. Mesmo writer, WAL/FULL e orçamento de page-cache.
  Gerenciador mostra diagnósticos agregados de armazenamento/RPC/SQL sem valores
  ou SQL textual; o ring buffer Redis não multiplica o payload de diagnóstico.
- Zapo 1.13 herda correções de ACK de status e addons próprios, otimizações
  Redis de limpeza/TTL e suporte PQ. Migração/backups contemplam Kyber,
  last-resort, contador/flag, sessões `lid_pq` e auth PQ. Backups antigos dos
  pares auditados continuam aceitos; pares mistos/desconhecidos falham.
  Noise PQ não é habilitado pela aplicação. A revisão Web continua vindo do SDK
  (`2.3000.1055156383` nesta release), preservando overrides e recuperação 405.
- Aceite de envio Zapo é confirmado antes do cache/eco auxiliar. A cópia de
  mídia usa stream e prazo próprio; retomada comprovada por recibo não reenviará
  a mensagem, inclusive sem idempotência de saída. `sent` não é `delivered`.
- VoIP deduplica respostas 2xx concorrentes do mesmo INVITE. Uma aplicação de
  SDP/admissão por transação; retransmissões recebem ACK sem BYE ao vencedor.
  Socket/From-tag/CSeq e `answered_elsewhere` continuam protegidos.
- Script de host IPv6 ganha SNAT opt-in restrito à subnet ULA Docker e regra
  própria identificada, com testes de isolamento. Ele fica em `deploy/ipv6-ddns`:
  não é executado automaticamente pela imagem e não altera o host nesta release.
- Guias PT/EN, OpenAPI/referência e Postman atualizados; desktop/mobile mantêm
  diagnósticos limitados e tabelas com rolagem interna.

## Gates de release

Suíte local final da 4.0.48: **504 suítes / 5.290 testes aprovados**, zero
falhas; cinco suítes / 42 testes opcionais mantiveram os gates existentes.
Build de runtime/frontend, lint, lockfile Baileys e runtime mobile aprovados.
Documentação compilada pelo VitePress e validada: **69 páginas, 181 caminhos,
229 operações**, com OpenAPI/referência/Postman regenerados. Os nove testes
sintéticos do updater IPv6 passaram sem acesso à VPS/RB/Cloudflare.
O VoIP passou typecheck/build e 586 testes, sem falhas; dez testes opcionais
mantiveram seus gates existentes no Windows. Bootstrap Linux com `dist` atual,
sem rede/hostpaths: somente `empresa-padrao`, zero sessões/contas/ramais/grupos.

Evidências detalhadas:

- [Zapo 1.13, persistência e integração real local](zapo-1.13-dev-validation-20261212.md).
- [RPC/armazenamento e carga comparativa](session-storage-rpc-dev-validation-20261212.md).
- [Confirmação de mídia sem reenvio](outgoing-media-ack-dev-validation-20261203.md).

O teste nativo WebRTC opt-in ainda **não está aprovado**: ensaios anteriores
terminaram com falha nativa na saída, inclusive em testes preexistentes. Não se
oculta esse exit code nem se considera a suíte padrão prova de áudio real.
O gate Linux do workflow exige FFmpeg. Apps iOS/Android e ViperChat não são
recompilados nem publicados por esta tag.

## Implantação e rollback

Deploy é do operador. Preservar Compose/âncoras, volumes, auth, bancos,
gravações e backups; não usar `down -v`, purge ou replay de filas como atalho.
Não sobrepor os arquivos novos com hostpaths de JavaScript de imagem antiga.
O updater de host IPv6, quando utilizado, exige atualização operacional separada.

Preservar backup íntegro antes da atualização. Após gerar sessões PQ, um SDK
antigo não entende a nova criptografia: trocar apenas a imagem não garante
rollback; avaliar estado/backup e nunca executar a mesma conta em paralelo.
Atualizar o owner/consumidores de storage antes dos produtores, sem retirar
`.identity` enquanto houver trabalho. Em erro de escrita incerta, reconciliar
o estado antes de repetir a operação.

Após atualizar, conferir versão/revisão efetivas, pendências/erros/CPU/I/O/RAM,
envios/recibos, agenda e backups. Homologar QR e chamadas reais SIP/WebRTC,
transferência e gravação; não declarar todos os gargalos ou cortes de áudio
resolvidos somente pelo laboratório ou pelo sucesso da compilação.
