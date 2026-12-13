# Confirmação de mídias após aceite — diagnóstico e validação DEV

Data: 03/12/2026. Base: ViperConnect 4.0.47 (`mobile-primary`).

## Escopo e autorização

- Produção: consultas somente leitura a logs, estado, filas e métricas.
- DEV: implementação, testes e reprodução de falhas com conteúdo sintético.
- Nenhum reenvio real, reparação de mensagens antigas, deploy, restart,
  commit/push ou alteração de sessão/credencial de produção nesta etapa.
- ViperChat foi consultado como consumidor de referência; não foi alterado.

## Evidência de produção

Horários abaixo em America/Cuiaba, sem conteúdo, links assinados ou credenciais.

| Caso | Sequência observada | Conclusão |
| --- | --- | --- |
| Áudio, conta 17, conversa #6062, 171.264 bytes | 12:30:18 criado; 12:30:22 no worker; 12:30:23 `ECONNRESET`; retry 12:31:23; aceite 12:31:25; entregue 12:31:26; lido 12:33:48 | Aproximadamente 68 s até entrega, principalmente por retry de 60 s. Recibos entregue/lido chegaram ao ViperChat. Não confundir leitura tardia com atraso de envio. |
| APK, conta 1, conversa #16357, 17.935.382 bytes | 12:39:11 criado; 12:39:20 no worker; 12:39:57 aceite do provider; 12:40:03 `AbortError` auxiliar; 12:41:03 retry ignorado pela idempotência | WhatsApp recebeu, mas a confirmação não foi produzida antes da falha auxiliar. ViperChat permaneceu em progresso. |

O áudio passou aproximadamente 4 ms na fila de entrada; o APK, 2 ms. Durante a
coleta, filas de envio/webhook e Sidekiq estavam vazias, CPU aproximadamente 98%
ociosa, cerca de 3 GB de RAM disponíveis e sem I/O wait significativo. Redis
ViperConnect tinha aproximadamente 49 MB de dados/127 MB RSS, sem clientes
bloqueados, evictions ou conexões rejeitadas. A swap ocupada não mostrou
thrashing na amostra; isso não exclui pressão histórica.

Os aproximadamente 27.569 itens em `unoapi.media.delayed` eram remoções agendadas
de mídia (TTL de 30 dias), não envios pendentes. Dead letters históricos foram
preservados. Versões consultadas: ViperConnect 4.0.47 e ViperChat
`v4.16.14-viper.5-ce`; esses dados são uma fotografia, não monitoramento contínuo.

A stack do `ECONNRESET` não identifica o endpoint que resetou a conexão. Não há
evidência suficiente para atribuir a origem ao S3, WhatsApp, RB ou ViperChat.

## Causa corrigida no código

Antes: aceite do provider → novo GET auxiliar com timeout de 6 s →
`arrayBuffer()` do arquivo inteiro → upload/cache → eco → recibo `sent`.
Se o GET/cache falhasse, `sent` não era publicado. No retry, a chave já existente
fazia o job retornar sem retomar recibo, cache ou eco.

Agora, no fluxo Zapo:

1. Consultar evidência de envio da sessão, sem tratar falha de consulta como miss.
2. Fazer o envio apenas se ainda não houver aceite comprovado pelo guard.
3. Registrar/enfileirar o resultado de aceite **antes** da conclusão auxiliar.
4. Copiar o link por stream HTTP → storage com prazo próprio de 60 s.
5. Persistir metadata apenas depois da gravação e então publicar o eco.
6. Em retry pós-aceite, retomar a conclusão com o mesmo ID, sem novo envio.
   Metadata já confirmada para sessão/mensagem/MIME evita download repetido.

Também foram testados erro explícito junto de `ok` (erro prevalece), falhas
de storage/guard, status avançados, Base64 preparado, fonte por media-ID, grupos,
eco de texto, publicação de recibo/eco e idempotência antiga desligada. A cópia
da chave no job agora é aguardada. Fixtures antigas foram corrigidas para
consultarem a chave do ID correto e distinguirem eco de recibo; o contrato
esperado das funcionalidades existentes não foi enfraquecido.

## Reprodução Linux isolada

Script versionado: `scripts/validate-outgoing-post-send.cjs`.

Ambiente: imagem local `viperconnect-mobile-lab:dev`, container descartável,
`--network none`, 1 CPU, limite de 512 MiB, heap Node de 256 MiB, `/tmp` em tmpfs
de 192 MiB. Apenas o runtime compilado e o script foram montados read-only;
nenhum volume, banco, token ou mídia de sessão real foi utilizado.

Runtime do container: Node 24.22.3, SQLite 3.54.1 e node-fetch 2.7.0. A imagem
reaproveitada contém SDK Zapo 1.12.0; o checkout/suíte Jest usa 1.12.2. Como o
provider é simulado, esse smoke não homologa transporte WhatsApp de nenhuma
dessas versões nem substitui teste com SDK/WhatsApp real na imagem publicada.

Reais: HTTP loopback, erros de socket, streaming para arquivo, `IncomingJob`,
helper de conclusão, SQLite nativo, DataStore e projeção SQLite de status.
Simulados: provider WhatsApp, transporte AMQP, receptor de webhook e barramento
Redis de invalidação. Entre falha e retry, job e conexões SQLite são recriados
para provar que a retomada depende do estado persistido, não de uma flag local.
O intervalo de retry da fila é exercitado por chamada controlada no smoke,
não por esperar um RabbitMQ real. O deadline de 60 s do cache é real.

Resultados da primeira execução completa (todos aprovados):

| Cenário | Aceites no provider | Confirmação | Resultado |
| --- | --- | --- | --- |
| APK 17,9 MB, GET com início atrasado 7 s | 1 | 26 ms | Cópia concluída em 7.123 ms; confirmação não esperou pelo GET. |
| Repetição do mesmo cenário com nova mensagem | 1 | 3 ms | Cópia concluída em 7.060 ms. |
| Resposta HTTP interrompida após 64 KiB, depois retry | 1 | 2 ms | Stream interrompido terminou no deadline real de 60 s; retry completou sem novo envio. |
| Reset antes do aceite, áudio de 171.264 bytes | 1 em 2 tentativas | 8 ms após início do cenário | Nenhum recibo inventado na tentativa que falhou; segunda tentativa aceitou e completou. |
| Falha ao enfileirar recibo após aceite | 1 | 4 ms | Retry publicou recibo e só então iniciou a cópia. |
| Falha de eco após cache persistido | 1 | 3 ms | Retry reaproveitou cache; um único download/upload. |
| Cache permanentemente HTTP 403 | 1 | 2 ms | Confirmação preservada; nenhuma metadata de cache/eco inventada, mesmo no último retry. |

Maior bloco/buffer observado no sink: 65.536 bytes; não houve chamada a
`saveMediaBuffer` nesse caminho. Pico do processo do smoke: RSS 126.488.576 bytes
(aproximadamente 120,6 MiB), memória externa 10.908.666 bytes (10,4 MiB).
Esses números incluem o servidor HTTP sintético e não são estimativa de consumo
do worker em produção nem benchmark de multipart S3 real. O S3 mantém os buffers
internos de multipart existentes; não se promete RAM zero.

Uma segunda execução independente dos mesmos sete cenários também passou:
confirmações em 2–11 ms, maior buffer de 65.536 bytes, um único aceite por
mensagem. Pico RSS de 125.689.856 bytes e memória externa de 13.859.171 bytes.
O deadline real pós-interrupção voltou a limitar a cópia a aproximadamente 60 s.

## Comandos de validação

Validação final local concluída, incluindo a preservação de `played`: 501 suítes
aprovadas, 5 já ignoradas; **5.235 testes aprovados e 42 ignorados** (5.277 no total),
sem falhas, em 203,9 s. Execução
serial com heap de 1.536 MiB e sem coverage. A suíte local inclui 14 testes IPv6
preexistentes ignorados pelo Git; os totais não devem ser tomados como contagem
fixa do CI. Build runtime e verificação do grafo Zapo-only passaram; lint dos
dois arquivos de produção alterados e validação do site também passaram
(69 páginas, 181 caminhos, 229 operações). OpenAPI/Postman/referência do site
foram regenerados. Não foi executado lint global de arquivos não alterados.

Em PowerShell no checkout real, o build pode ser direcionado a uma pasta
temporária única fora do Nextcloud, sem duplicar `node_modules`:

```powershell
$repo = (Get-Location).Path
$validation = Join-Path $env:TEMP ('viperconnect-postsend-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $validation
node --max-old-space-size=1536 node_modules/typescript/bin/tsc -p tsconfig.runtime.json --outDir "$validation/dist"
docker run --rm --network none --memory 512m --cpus 1 --workdir /tmp --tmpfs /tmp:rw,size=192m --mount "type=bind,source=$validation/dist,target=/app/dist,readonly" --mount "type=bind,source=$repo/scripts/validate-outgoing-post-send.cjs,target=/app/scripts/validate-outgoing-post-send.cjs,readonly" -e VIPERCONNECT_SYNTHETIC_POST_SEND=true --entrypoint node viperconnect-mobile-lab:dev --max-old-space-size=256 /app/scripts/validate-outgoing-post-send.cjs
node --max-old-space-size=1536 node_modules/jest/bin/jest.js --runInBand --coverage=false
node --max-old-space-size=1536 node_modules/eslint/bin/eslint.js src/jobs/incoming.ts src/services/messages/outgoing_media_completion.ts
node scripts/openapi-to-json.mjs
node scripts/openapi-to-postman.mjs
node docs-site/scripts/sync-openapi.mjs
node docs-site/scripts/validate-docs.mjs
```

Só continue ao comando seguinte se o anterior terminar com exit 0. Não substitua
esse container pela stack DEV com sessões reais/autoConnect. Ao finalizar,
inventarie e remova apenas a pasta temporária criada por essa execução; os
arquivos do smoke dentro do container são removidos no `finally` e pelo `--rm`.

Limpeza desta entrega: os dois containers do smoke terminaram com exit 0 e
foram removidos com seus tmpfs. A pasta temporária de compilação/relatórios foi
inventariada (975 arquivos, 7.254.058 bytes, cerca de 6,9 MiB); o caminho absoluto
e a ausência de reparse points/containers ativos foram conferidos. A tentativa
de remoção foi **bloqueada pela política do ambiente**, sem execução. A pasta
continua em
`C:\Users\caita\AppData\Local\Temp\viperconnect-postsend-aa7f488af4364aa0a7d04c98424b3d8a`.
Não houve nova tentativa por outro mecanismo. Ela contém somente build e
relatórios regeneráveis desta tarefa, sem `node_modules` ou dados de sessões.
Fontes, testes, este relatório, script de reprodução, imagens Docker
compartilhadas, volumes e temporários de outras tarefas foram preservados.

## Limites e pendências reais

- `sent` é aceite, não prova de entrega/leitura ou de exibição no ViperChat.
- O consumidor precisa aceitar eventos repetidos do mesmo ID/etapa. Não existe
  atomicidade distribuída entre WhatsApp, SQLite/Redis e RabbitMQ; evidência de
  aceite ausente/perdida não permite prometer exactly-once.
- A conclusão ainda é aguardada pelo job de entrada e ocupa seu slot enquanto
  termina ou atinge o deadline. Não foi criada fila nova, aumentado prefetch
  nem alterado o orçamento/backoff de retries.
- Reset **pré-aceite** segue com retry AMQP de 60 s. Origem do reset de produção
  permanece não identificada; não reduzir backoff/repetir envio ambíguo às cegas.
- Cache/eco permanentemente indisponíveis podem terminar em dead letter como
  conclusão incompleta. Isso não desfaz o envio aceito.
- S3/WhatsApp e consumo do webhook no ViperChat real não foram acionados no
  smoke. Homologação real e eventual reparação do APK antigo são etapas
  separadas que exigem autorização.
- Fonte, guias PT/EN, OpenAPI e Postman foram atualizados localmente. Isso não
  significa imagem compilada/publicada nem correção já aplicada em produção.
