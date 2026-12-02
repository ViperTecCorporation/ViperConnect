# Entrega HTTP sem espera de cache auxiliar — 01/12/2026

Complemento autorizado pelo usuário após o isolamento de identidade. A fila de
entrega ainda acumulava porque o enriquecimento opcional aguardava gravações
de cache de contatos na fila serial antes do POST. Este complemento mantém a
blacklist obrigatória e retira somente esse cache derivado do caminho crítico.

## Implementação

`WebhookContactCacheQueue`: uma tarefa ativa e no máximo 16 tarefas retidas por
processo, FIFO, sem payload completo. O chamador projeta somente wa_id/from e
nome. Em saturação/restart, cache opcional pode ser dispensado. Não é fila de
mensagens nem guarda de autorização; não transporta envios ou recibos e não
altera IDs, retries de entrega, filtros ou gravações canônicas. Rejeição do
cache libera o slot sem tornar um webhook aceito uma falha/reenvio. Cache não
tem promessa de persistência nem requer replay em rollback.

Testes: middleware de entrega envia o mesmo ID/payload mesmo com setContactInfo
pendente; blacklist continua consultada e bloqueio continua impedindo POST.
Capacidade, FIFO, rejeição e retomada da fila auxiliar testadas. Suíte completa:
497 suites/5.181 testes aprovados, zero falhas, cinco suites/42 testes ignorados
existentes. TypeScript e lint aprovados. Sem envio a clientes nos testes.

## Hostpatch restrito ao broker

O checkout tinha mudanças anteriores em OutgoingCloudApi. Para não implantá-las
implicitamente, o preparo usou o fonte HEAD original, conferiu seu JS contra o
hash de produção e aplicou somente a projeção/fila auxiliar e import do módulo.
Não incluiu os módulos de telemetria/deadline/lanes ainda pendentes de publicação.
Fonte atual contém ambas as melhorias para consolidação futura; o patch ativo
é menor e não deve ser confundido com toda a imagem/checkout.

Artefato local: `C:/Users/caita/.codex/runtime/viperconnect-contact-cache-20261201/`.
Dois arquivos: services/outgoing_cloud_api.js e services/webhook_contact_cache_queue.js.
SHA256 respectivamente:
`2bc745190e787c964a679a189ec3a6334a660bd9c981c054f011dbffac9a9c0f`,
`da53d97cd73aa603e7a948684ebb3daeeabefd099d0aca98b60b71f3bb8ead5b`.

Aplicação: 22:20:41 UTC / 18:20:41 America/Cuiaba. Somente unoapi-broker foi
recriado (aproximadamente 1,6 s), mesma imagem 4.0.46. Worker Zapo e os demais
serviços não foram reiniciados. Binds read-only e hashes conferidos; os quatro
mounts do isolamento anterior de identidade foram preservados. Compose Portainer
stack 21 alterado somente em volumes do broker, com igualdade semântica dos
demais campos. Backups root-only permanecem na VPS, sem exportar credenciais:
`/var/snap/docker/common/viperconnect-hostpaths/contact-cache-20261201/`.

Rollback: conferir que não houve alterações posteriores de Compose, restaurar
o compose.before.yml deste complemento e recriar somente broker, sem build/pull.
Isso conserva o patch anterior de identidade. Não apagar/mover filas nem repetir
envio. Se for reverter também o isolamento anterior, drenar identity antes de
reverter seu consumidor no worker.

## Primeiras medidas (acompanhamento em andamento)

- Antes do complemento: outgoing 1840/4, legacy storage 1988/1.
- 22:21:15 UTC: outgoing 1658/4; 191 respostas HTTP 200 na amostra do novo broker,
  sem erro estruturado. HTTP 200 não comprova reprodução ou todos os destinos.
- 22:22:33 UTC: outgoing 766/4, legacy 1779/1, identity 0/0.
- Banco: 93 mensagens UnoAPI atualizadas entre as 2.000 mais recentes na amostra
  até 22:22:32 UTC; não equivale a 93 mídias novas ou a todas as confirmações.
  Histórico importado pode ter created_at antigo: por isso a ausência inicial
  no recorte por created_at não provava ausência de ingestão.

Não se declara ainda que todo o backlog, mídias históricas ausentes ou a falha
intermitente SignatureDoesNotMatch foram resolvidos. Sem mudança de credenciais,
bucket, ACL, dados de clientes ou orçamento de tentativas. Sem commit/push/tag.
