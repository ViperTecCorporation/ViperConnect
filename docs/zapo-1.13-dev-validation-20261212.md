# Atualização Zapo 1.13 — validação DEV — 12/12/2026

## Escopo

Atualização local no ViperConnect, preservando diffs anteriores de RPC,
mensagens/mídia e IPv6. Sem produção, SSH, restart, chamadas/mensagens reais,
commit, push, tag ou publicação de imagem. Sem alteração no ViperChat ou no
checkout do serviço VoIP. O plugin `@vipertec/zapo-voip` permanece
`1.0.0-viper.7`, sem substituir suas correções locais por código upstream.

| Dependência | Anterior | Atual |
| --- | --- | --- |
| `zapo-js` | 1.12.2 | 1.13.0 |
| `@zapo-js/store-redis` | 1.3.0 | 1.4.0 |
| `@zapo-js/store-sqlite` | 1.2.0 | 1.4.0 |

Manifesto, lockfile e pacotes instalados conferidos. Instalação por Yarn
1.22.22, sem scripts de terceiros; o postinstall de pagamentos da aplicação
foi reaplicado explicitamente com sucesso. Nenhuma nova dependência transitiva
foi adicionada. Runtime DEV: Node 24.18.0/OpenSSL 3.5.7; ML-KEM-1024 disponível.
O `WA_VERSION` continua `2.3000.1055156383`; overrides de sessão/worker e
`recoverFromClientTooOld=true` para Web foram preservados.

## Adaptações

- Migração Redis → SQLite de prekeys Kyber e seu contador/flag, com rejeição
  de IDs/metadados inválidos e dados incompletos. Chaves de uso único continuam
  consumíveis uma vez; last-resort continua reutilizável. Sessões `lid_pq` e
  chave `serverStaticPqKey` preservadas pelos codecs oficiais.
- Leitura exclusiva do snapshot imutável, sem consumo de prekeys ou escrita
  na origem. Índices derivados não substituem os registros criptográficos.
- Famílias novas cobertas pelo backup manual, persistência de estado, métricas
  apenas de metadata e limpeza com fingerprints/lease/geração/backup obrigatório.
- Metadados de backup identificam 1.13.0/1.4.0. Importadores mantêm os pares
  legados auditados: SDK 1.9.0/1.11.0/1.12.0/1.12.1/1.12.2 com store 1.3.0.
  Pares mistos ou desconhecidos falham explicitamente.
- Mesmo writer/conexão Node SQLite, WAL/FULL e orçamento de cache. Migrations
  SDK aditivas 0021/0022; sem redefinição de auth, driver ou pareamento.
- `noisePq` não foi configurado. Noise PQ segue desligado; Signal PQXDH depende
  das flags do servidor, suporte ML-KEM e store compatível, conforme o SDK.

## Verificações

- Suíte completa final: **504 suítes / 5.290 testes aprovados**, zero falhas;
  5 suítes / 42 testes opcionais ignorados. Aproximadamente 203 segundos.
  Cobertura: statements 74,09%, branches 64,58%, functions 75,77%, lines 76,13%.
  Thresholds mantidos. Os 5.280 testes da etapa anterior eram com 1.12.2;
  esta é uma execução nova, com as dependências atualizadas.
- Casos novos incluem migração real pelos stores oficiais, escopos clássico/PQ,
  auth binário, contadores, dados incompletos, consumo de prekeys, backup
  criptografado/restauração byte a byte, pares legados/mistos, métricas, limpeza
  protegida e inicialização/descarte do plugin VoIP real no SDK novo.
- `npm run build`, typecheck e guard do grafo Zapo-only aprovados. Patch de
  pagamentos reaplicado; os testes de mensagens/pagamentos/recibos passaram.
- OpenAPI JSON, referência do site e Postman regenerados; documentação validada:
  **69 páginas, 181 caminhos e 229 operações**. Diff sem erros de whitespace
  considerando CRLF já existente no lockfile; formato original preservado.

### Integração local, sem contas reais

`scripts/validate-zapo-113-storage.cjs`: Redis/Valkey real em loopback e stores
1.4.0 reais. **16 registros migrados**, auth PQ, sessões `lid_pq`, snapshot
SQLite independente, contador preservado, quatro consumos concorrentes com
somente um vencedor, last-resort reutilizado, TTL renovado e limpeza mantendo
a outra sessão. Fixtures de chaves são sintéticas; isto não valida uma sessão
criptográfica real negociada com WhatsApp. O script recusa destino fora da
porta de laboratório 16385 em loopback.

`scripts/validate-storage-rpc-e2e.cjs` repetido: wrapper RPC/handler reais,
RabbitMQ, SQLite e Valkey. 50 escritas ordenadas e 50 leituras equivalentes
concorrentes; owner/geração/prazos e escrita incerta reconciliada sem replay.
Uma fila de resposta, zero pendências/bytes/confirms ao final. O leitor de
configuração continua injetado para fixtures: não é boot completo da stack.

Reteste de carga `RPC_LAB_SECONDS=2 node scripts/validate-storage-rpc-performance.cjs`:
**740 pedidos concluídos**, zero falhas/backlog nos patamares 10/25/50/100 RPC/s.
P95 novo de 3,62 ms no patamar de 100/s, uma fila compartilhada. Rajada: oito
admitidos, 72 recusados antes de publicar. Timeout intencional confirmou uma
escrita única; zero buffers/pendências retidos. É smoke curto, não substitui o
ensaio sustentado de 20s por patamar da etapa anterior, nem prova economia de
RSS ou reprodução do tráfego de produção. Recursos do host não eram exclusivos.

### Linux

Container descartável, sem rede, com checkout somente leitura, 256 MiB/1 CPU.
Node **24.21.0**, SQLite **3.53.4**, SDK **1.13.0**. Stores PQ, contador/flag,
snapshot, last-resort e ML-KEM nativo aprovados. O filesystem temporário foi
removido com o container. Reutilizou-se apenas o runtime de imagem de laboratório
já existente; não foi compilada nem publicada uma imagem unificada nova.
O runtime herdava uma referência a certificado extra ausente do laboratório;
houve um aviso de carregamento, sem tráfego de rede ou teste TLS nesta execução.

## Limites operacionais

O laboratório usa somente fixtures sintéticas. Não comprova QR/entrega/áudio
com uma conta real nem ausência de toda pressão de memória/disco de produção.
Os ganhos Redis do upstream são principalmente limpeza e renovação TTL;
não substituem a correção de transporte RPC nem tornam SQL síncrono paralelo.

Rollback após gerar sessões PQ não é garantido por simples downgrade de imagem:
um SDK antigo não implementa a nova criptografia. Preservar backup íntegro
pré-atualização, avaliar estado remoto e testar antes de voltar; nunca apagar
chaves nem rodar instâncias concorrentes. Backups antigos podem ser importados
pela versão nova; isso não significa que arquivos novos funcionem na antiga.

## Limpeza

Os containers RabbitMQ/Valkey exclusivos dos testes foram parados/removidos
(`--rm`), assim como o container Linux. Não se tocaram containers ou volumes
dos demais ambientes. As fixtures individuais foram removidas em `finally`.

A política da ferramenta bloqueou a remoção da pasta agregada de testes abaixo.
Ela ficou preservada, com **124.043.087 bytes (aproximadamente 118 MiB)** de
logs, cobertura e caches regeneráveis. Não contém `.git` ou reparse points;
não havia processo da tarefa usando a pasta na conferência final. Não se tentou
contornar o bloqueio. Limpeza dessa pasta permanece pendente:

`C:\Users\caita\AppData\Local\Temp\viper-zapo113-dev-20261212-7d91b2`

Fontes: [release 1.13.0](https://github.com/vinikjkkj/zapo/releases/tag/v1.13.0),
[Redis 1.4.0](https://github.com/vinikjkkj/zapo/blob/v1.13.0/packages/store-redis/CHANGELOG.md),
[SQLite 1.4.0](https://github.com/vinikjkkj/zapo/blob/v1.13.0/packages/store-sqlite/CHANGELOG.md).
