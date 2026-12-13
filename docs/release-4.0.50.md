# ViperConnect 4.0.50 — respostas IQ sem bloqueio por manutenção PQ

Preparação autorizada em 12/12/2026. Publicação depende dos testes e workflows
concluídos; publicação não atualiza a VPS. As versões 4.0.48/4.0.49 continuam
retiradas e não devem ser reinstaladas por cache.

Imagem integrada: `ghcr.io/viperteccorporation/viperconnect:4.0.50`.
Documentação: `ghcr.io/viperteccorporation/viperconnect-docs:4.0.50`.
Zapo **1.13.0**, stores Redis/SQLite **1.4.0**, plugin **1.0.0-viper.7** e
VoIP **0.1.76**, revisão imutável
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`. O VoIP não teve nova alteração
de fonte nesta correção; o workflow testa e incorpora essa revisão exata.

## Defeito reproduzido

Na Zapo 1.13, notificações `encrypt/pq_count` aguardam reposição de chaves PQ.
Oito notificações podem ocupar os oito slots inbound enquanto aguardam a mesma
reposição. O IQ de resposta chega, mas fica atrás dos handlers que esperam por
ele; o keepalive também expira. Esse handler PQ não existia na 1.12.2.

O ensaio anterior de dez conexões/textos não gerava esse cenário. A matriz nova
usa dez clientes e 8/16/32 notificações por cliente, tanto aceite quanto recusa
do IQ de reposição. Antes do patch: os seis controles PQ desligado passaram;
os seis cenários PQ ligado falharam com timeout em todos os dez clientes.
Também foi reproduzido IQ retido atrás de oito status cujo store estava lento.

Isso demonstra um mecanismo de regressão, não prova que explique sozinho todos
os episódios de produção. O número Web inicial dos SDKs 1.12.2/1.13.0 é igual:
`2.3000.1055156383`; não foi necessário baixar a versão ou desligar PQ.

## Correções

- Etapa limitada de decode/classificação independente dos oito handlers de
  negócio; somente IQ `result/error` correlacionado a uma consulta pendente da
  conexão atual pode resolver antecipadamente. Demais stanzas/ACKs continuam
  no pipeline normal. Criptografia, certificados e política de retries permanecem.
- A origem Noise/geração é conferida antes e depois da classificação assíncrona.
  Trabalho antigo não resolve um ID reutilizado na conexão substituta.
- Filas e cache são limitados; não se aumenta a concorrência de negócio nem se
  transforma a manutenção de chaves em trabalho destacado sem supervisão.
- Fetch de revisão 405 deduplicado por cliente; cancelamento/episódio substituído
  impedem alteração tardia do override. `recoverFromClientTooOld=true` preservado.
- Inicialização pendente tem prioridade sobre o cache da fábrica; bind/envio
  concorrente não recebe um cliente ainda em conexão.
- Postinstall audita SDK/fontes e formatos CJS/ESM; o checker da imagem exige
  os componentes corrigidos. Ausência de hook/patch falha explicitamente.

Limites: um classificador ativo, oito handlers de negócio e orçamento conjunto
de 4096 tarefas aguardando. O probe aceita até 256 KiB/2 MiB após inflate; o
cache contabiliza até 8 MiB de stanzas, não heap/RSS total. Frames maiores,
inflater customizado e filtros de stanza ativos usam o caminho original e não
recebem a nova garantia de prioridade. Cache cheio não impede sondar IQs.
O marcador final exigido é `VIPER_ZAPO_INBOUND_LIVENESS_V2`; o V1 intermediário
não foi publicado. Não reinstalar código de ensaios intermediários por hostpath.

## Verificação real autorizada em DEV

Apenas a sessão exclusiva de DEV final 3915, sem iniciar a final 9251, sem QR
ou reconexão de contas de produção. Um texto técnico foi enviado ao número do
operador com autorização explícita: aceite em 650ms, recibo **delivered**, 120s
online e onze keepalives. A conta tinha PQ upload/1:1 desligados; isso não
homologa interoperabilidade PQ real. Nenhum envio de resultado incerto é repetido.

Após a correção final V2: um novo texto teve aceite em 592ms e recibo
**delivered**, com 180s online, dezessete keepalives e nenhuma queda. Três textos
técnicos ao todo foram enviados exclusivamente ao destinatário autorizado,
em execuções separadas; o terceiro usa a correção final, os anteriores são A/B.

## Validação concluída em DEV

- **510 suítes / 5.362 testes aprovados, com cobertura**, sem falhas; cinco
  suítes/42 testes opcionais já desativados foram preservados.
- Matriz PQ de dez clientes e doze cenários passou após V2; casos vermelhos
  antes do patch estão registrados. Suítes de geração, overflow/10.000 frames,
  status, migração V1→V2 e checker de imagem passaram juntas: 62 testes.
- ClientZapo completo, SDK e SQLite Uno/SDK reais: dez sessões, 200 envios
  decifrados pelo peer e 200 recebimentos persistidos, tanto PQoff quanto PQon.
  Zero timeouts IQ, clientes duplicados ou retorno prematuro; dez uploads PQ
  no cenário ligado. Controle Redis é fixture explícita, sem bootstrap Rabbit.
- Web: dez sessões, 300 mensagens por sentido, perfis default/pessoal/Business
  e versões isolados no payload recebido pelo servidor sintético.
- TypeScript, lint e documentação passaram; checker exige VoIP imutável,
  SDK exato e marcadores de patch em ambos os formatos.

O peer sintético usa ratchet Signal clássico; PQon valida política e
provisionamento, não interoperabilidade PQ1:1 real. O servidor fake recebeu
somente um handler preciso para `group.list`/`w:g2`/`participating` (agenda de
grupos vazia), pois não respondia essa consulta: não se ignoraram timeouts.

Consulte a [investigação](incident-4.0.47-4.0.49-comparison-20261212.md) e os
[workflows da tag](https://github.com/ViperTecCorporation/ViperConnect/actions?query=branch%3Av4.0.50).
Imagem disponível somente após build/publicação e manifesto aprovados.

## Implantação pelo operador

Preserve Compose/âncoras, volumes, auth, SQLite, Redis, gravações e backups.
Hostpaths de código antigos podem esconder as correções empacotadas: revisar
os binds antes de atualizar. Não apagar volumes, credenciais ou estado PQ nem
restaurar snapshots criptográficos cegamente. Após uso de PQ, downgrade de
imagem sozinho não garante rollback.

A correção de liveness não é uma garantia nova de drain de manutenção PQ em
migração/backup: tarefas internas de manutenção do SDK têm lifecycle próprio.
Não remover as barreiras de armazenamento nem liberar a sessão antes da
validação de backup. O updater IPv6 do host, service-control agent e ViperChat/
iOS/Android não são atualizados automaticamente por esta imagem.

Comece por um canário e confira envio/recibo, estabilidade e recursos antes de
ampliar o rollout. A validação DEV não autoriza deploy automático em produção.
