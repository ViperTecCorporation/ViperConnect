# Correção de contenção de identidade — DEV, 01/12/2026

## Evidência e escopo

Em produção, após reinício pelo usuário, o broker continuou acumulando entregas.
As stacks dos erros identificaram `sendHttp -> resolveBlacklistAliases -> byPhone
-> sessionContacts.read -> sessionStorageRpc (query.contact)`, antes do POST do
webhook. Consultas diretas limitadas aos bancos de sessão eram rápidas, mas uma
consulta pela fila compartilhada não respondeu em 17 s. Não se atribui esse
gargalo a uma falha física do bucket.

Implementação local no checkout/branch existentes, sem alterar produção,
credenciais, filas persistidas ou dados dos clientes; sem commit/push/release.
Alterações anteriores de outros contextos permanecem preservadas.

## Mudança

- Uma fila durável `.session-storage.<owner>.identity`, prefetch 1, por owner.
  Atende somente `query.contact` e sete leituras locais de aliases/metadados
  explicitamente autorizadas no código. `data.loadJid`, que pode consultar rede
  e gravar cache, NÃO pertence à lista. Não é paralelização de mutações.
- Fila original e seu prefetch 1 permanecem: mídia, listagens, importação e
  todas as escritas. Pedidos antigos de leitura continuam sendo atendidos nela,
  sem transferência, exclusão, republicação ou reset de retries.
- Novo consumidor recusa escritas/mídia e mantém validação de sessão, owner,
  generation, prazo e estado migrating/restoring. Resposta atrasada/erro de
  consulta não libera a blacklist. Payload público, IDs e TTL de bloqueio iguais.
- A blacklist reconhece quando seu gateway já procura as duas formas do PN,
  evitando RPC duplicado para a mesma identidade normalizada. Memoização apenas
  dentro da resolução atual, sem cache de misses, contatos ou decisões entre
  eventos. Gateway legado sem essa capacidade mantém o fallback anterior.

Uma consulta de identidade pode ultrapassar mídia ainda pendente de outra
requisição. Escritas permanecem seriais; chamadores que dependem de uma escrita
devem continuar aguardando sua confirmação antes da leitura. Um processo com
event loop inteiramente bloqueado ou uma falha do próprio SQLite não é resolvido
por separar filas dentro dele.

O timeout global S3 não foi alterado neste patch: reduzir indiscriminadamente
20 minutos para um minuto pode interromper transferências legítimas grandes.
A fila exclusiva remove essa dependência do caminho crítico de identidade.
O `SignatureDoesNotMatch` intermitente observado é uma pendência separada; não
se declara corrigido por isolamento nem se contornam assinatura/ACLs.

## Validação

Suíte completa: 496 suites e 5.178 testes aprovados, zero falhas;
cinco suites/42 testes ignorados existentes. O teste do instalador Linux que
falhou na rodada anterior também passou nesta execução. Testes focados: owner/generation, migração,
expiração, preservação de escritas/legacy queue e blacklist (sem fail-open).
Simulação mantém uma mídia pendente e conclui 1.500 consultas sintéticas na
fila de identidade. Testes de consumidores usam transporte simulado; não são
homologação com RabbitMQ/WhatsApp real ou prova de entrega em produção.
TypeScript runtime sem emissão e lint dos quatro arquivos de produção passaram.
Compilação runtime com heap 1536 MiB, grafo Zapo-only e sintaxe dos quatro
JavaScripts emitidos aprovados. Uma tarefa pesada por vez, sem alterar WSL.
Guias PT/EN atualizados, artefatos de documentação regenerados; validador aprovou
69 páginas, 181 caminhos e 229 operações. Não houve publicação dos documentos.

## Implantação futura e rollback

1. Conferir hashes/fontes em execução contra a base compilada do patch.
2. Atualizar primeiro o worker dono e confirmar consumidor `.identity` ativo,
   mantendo o consumidor original. Somente depois atualizar os produtores
   broker/HTTP. Aplicação/restart requer autorização operacional separada.
3. Medir fila pronta/unacked e erros novos; correlacionar evento/recibo no
   ViperChat. HTTP 200/ACK não prova renderização ou reprodução de mídia.
4. Rollback dos produtores volta a publicar na fila original. Manter consumidor
   compatível da `.identity` até esvaziar ready e unacked antes de reverter worker.
   Nunca purgar, mover mensagens ou repetir envio para clientes como atalho.

O módulo novo precisa acompanhar os três arquivos alterados. Não copiar o
`dist` inteiro de um checkout com outras mudanças para produção.

Arquivos compilados e manifesto de hashes preparados em
`C:/Users/caita/.codex/runtime/viperconnect-storage-identity-20261201/`.
São entregáveis pendentes, não temporários a apagar. Não houve cópia para VPS,
modificação de Compose, restart ou implantação. O `dist` compartilhado foi
regenerado pelo compilador, sem limpar caches/dependências do usuário.
Nenhum pacote de transferência ou dump foi criado nesta tarefa.

## Aplicação autorizada em produção — 18h08–18h14 America/Cuiaba

Após autorização explícita, hashes dos três módulos originais foram comparados
ao JS compilado do HEAD base nos dois containers: todos iguais. Quatro arquivos
conferidos e montados read-only, sem alterar imagem 4.0.46, credenciais, volumes
de sessão, concorrência existente, banco ou jobs. Uma fila de identidade é a
capacidade adicional limitada a um consumidor/prefetch 1.

Compose autoritativo: Portainer stack 21. Somente volumes de worker Zapo e broker
mudaram; igualdade semântica dos demais campos verificada. Original e estado de
rollback root-only permanecem na VPS em
`/var/snap/docker/common/viperconnect-hostpaths/storage-identity-20261201/`.
O Compose original contém configuração sensível e não foi trazido ao Windows.

Worker recriado primeiro (início 22:08:51 UTC), consumidor `.identity` confirmado;
broker recriado depois (22:09:24 UTC). Recriações aproximadamente 2,3 e 1,5 s,
respectivamente. Oito cópias/readonly mounts foram reconferidos após a troca.
HTTP, VoIP, RabbitMQ, Redis e ViperChat não foram reiniciados nesta aplicação.

Probe de leitura com identidade fictícia, sessão ativa e sem conteúdo de cliente:
9 ms na fila nova, comparado ao timeout anterior de 17 s. Reply queue de teste
cancelada/removida, pedido não persistente e com TTL/deadline. Sem reenvio.

Recuperação PARCIAL, não normalizado:

- Antes: outgoing 1721/4, legacy storage 2557/1.
- 22:09:53 UTC: outgoing 1748/4, legacy 2527/1; identity 0/0, consumidor 1.
- 22:12:49 UTC: outgoing 1807/4, legacy 2272/1; identity 0/0.
- 22:13:55 UTC: outgoing 1806/4, legacy 2206/1; identity 0/0.
- Na amostra dos logs do novo broker: quatro respostas HTTP 200 e nenhum erro
  estruturado novo até a consulta. Isso não comprova entrega das mídias citadas.
- Consulta SQL limitada não encontrou novas mensagens UnoAPI no recorte
  posterior à troca do broker. Recibos podem atualizar mensagens antigas e
  outros destinos podem responder 200; não declarar normalização por ACK.

O código de `OutgoingCloudApi` ainda aguarda enriquecimento auxiliar e gravações
de cache de contatos na fila serial antes do POST. Esse arquivo não pertence
aos quatro autorizados e não foi alterado em produção. É um ponto adicional
de contenção a corrigir/testar, sem confundir inferência do código com captura
da operação atualmente unacked. Nenhum payload foi consumido para inspecioná-la.

Pacote de transferência de 8 KiB removido no Windows e na VPS após conferir os
arquivos ativos. São intermediários regeneráveis, sem backup separado. Fontes,
entregáveis, manifesto, script e rollback necessário preservados. Nenhum dump,
prune, exclusão de mídia ou remoção de mensagens foi executado.
