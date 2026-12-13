# Entrega de mídia: consolidação para próxima versão estável

## Implementação

- RPC de identidade isolado das operações lentas e mutações, com fences e
  lista explícita de leituras locais. Metadata de mídia usa essa faixa também
  no HTTP; preparação/download/upload continuam na fila original.
- Cache derivado de contatos não bloqueia o POST. Fila auxiliar limitada a
  16 tarefas e sem alterar blacklist ou dados canônicos.
- Nova guarda `assertChatwootMediaIntegrity` impede POST de mídia cujo objeto
  ou ID esteja ausente. Erro genérico 503 sem conteúdo/contato/credencial.
  Orçamento original de retries mantido; sem converter falha em texto ou criar
  outra mensagem. Recibos, placeholders view-once e áudio opcional de sticker
  conservam seus contratos.

## Produção versus checkout

Identidade, cache auxiliar e leituras rápidas já receberam hostpatch autorizado
com rollback na VPS. A guarda de integridade é código novo para a próxima versão,
não se presume implantada por estar no checkout. Nenhuma imagem/tag nova aqui.
O código do checkout também contém mudanças de outros contextos: preservar e
validar a consolidação antes de publicar, sem sobrepor indiscriminadamente o
outgoing_cloud_api.js inteiro na produção atual.

A correção complementar do ViperChat bloqueia conclusão de ingestão sem anexo
e recupera apenas o arquivo da mensagem existente por identidade exata.
Caixas sem sessão cadastrada ou apontadas para outro ambiente não são corrigidas
inventando uma sessão, mudando número ou alterando credenciais automaticamente.

## Evidência e limites

Suíte completa após a guarda: 498 suites e 5.191 testes aprovados, 42 ignorados
existentes. Um teste adicional de integração de bloqueio antes do POST foi
acrescentado depois de a suíte completa iniciar: execução final focada de 41
testes aprovada. TypeScript e lint do helper aprovados. Guias PT/EN atualizados
e validados (69 páginas, 181 caminhos, 229 operações).

Não prova mídia reproduzida em aparelhos nem recuperação de todo o histórico.
Recuperações operacionais são auditadas por IDs na VPS, sem replay de webhook,
criação de mensagens ou envio ao cliente. Falha S3 intermitente de assinatura
não foi atribuída nem declarada resolvida por estas proteções.

## Consolidação e regressão ampliada

O checkout `mobile-primary` mantém RPC/allowlist, blacklist, cache auxiliar,
integridade, faixas de entrega e contexto de deadline. Os módulos novos
`src/services/session_storage/identity_queue.ts`,
`src/services/webhook_contact_cache_queue.ts`,
`src/services/messages/webhook_media_integrity.ts`,
`src/services/queue_delivery_context.ts` e `src/services/webhook_delivery_lanes.ts`
devem acompanhar seus chamadores no futuro commit/imagem. Não substituir o
subconjunto ativo pelo outgoing inteiro do checkout de forma isolada.

Nesta rodada, suíte completa: **498 suites / 5.192 testes aprovados**, com
42 testes/cinco suites ignorados existentes e zero falhas. Inclui o teste final
de bloqueio antes do POST. Sem commit/push, imagem ou publicação.

A inspeção de produção foi somente leitura: os 34 mounts dos dois projetos
permanecem read-only e iguais aos arquivos fontes na VPS. Broker ativo ainda
tem a primeira allowlist; HTTP e worker têm as leituras de metadata. A próxima
imagem deve unificar os módulos em todos os papéis, preservando consumidores
das filas antigas e novas. Código local testado não significa patch aplicado.

Relatório conjunto no projeto ViperChat:
`docs/consolidacao-midia-filas-20261201.md`. Build do runtime, lint e validação
dos documentos são verificações distintas de publicação da imagem.

A comparação por transpile no checkout confirmou igualdade byte a byte de
identity_queue, rpc, contacts_gateway, blacklist_identity e
webhook_contact_cache_queue com os respectivos artefatos de hostpatch mais
recentes. O outgoing difere deliberadamente: contém os complementos de
deadline e integridade além do bloco de cache já aplicado. Nenhuma correção
do hostpatch precisa ser reimplementada em outro arquivo ou descartada.

O build final de runtime foi emitido em diretório temporário externo ao
Nextcloud, com heap de 1536 MB. O verificador oficial do grafo passou
(Baileys não alcançável); identity_queue, RPC, cache auxiliar, integridade,
contexto de deadline e faixas constam no JavaScript emitido. Os cinco hashes
comparáveis ao patch recente também coincidem no build completo. Lint dos
17 arquivos de código/testes desta consolidação e validação dos documentos
aprovados. Não houve build/push de imagem, tag, deploy ou ajuste de sessão.

A limpeza do build temporário (3.119.490 bytes) foi bloqueada pelo ambiente.
Ele permanece em `C:/Users/caita/.codex/runtime/viper-media-consolidation-20261201/dist`;
não se contornou a restrição. Banco temporário e JSON Ruby foram removidos,
preservando o banco de teste anterior e os arquivos de rollback da produção.
