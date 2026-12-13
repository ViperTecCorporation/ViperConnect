# Recuperação de sessões e hostpatch — 13/12/2026 UTC

Base: `mobile-primary`, commit `7e6e5144`, imagem integrada 4.0.50,
Zapo 1.13.0/stores 1.4.0. Não muda SDK, versão Web, flags PQ, plugin ou serviço
VoIP. Horários deste documento em UTC; na coleta inicial ainda era 12/12 em
America/Cuiaba. Sem commit, push, tag ou nova imagem nesta intervenção.

## Diagnóstico confirmado antes da intervenção

- Quatro das dez sessões falharam na primeira conexão; a última abriu cerca de
  6min16s depois do início do auto-connect. O timeout de 10s compreende abertura
  do transporte/Noise e processamento local, não prova defeito IPv4/IPv6.
- O cleanup da fábrica cancelava o retry que o adapter acabava de agendar.
  Esse comportamento já existia na 47; não foi anunciado como origem nova.
- SQL de manutenção síncrona chegou a 6.705,97ms. O limite antigo de exclusões
  não limitava os candidatos examinados. SQL/cadência eram iguais na 47.
- O processo Web acumulou 664 recusas locais de admissão RPC. A rota legada de
  grupos fazia fan-out sem limite e conflitou com o teto novo de oito pedidos.
  O mecanismo foi reproduzido; não há correlação HTTP para atribuir todas as
  664 recusas reais a uma única rota.
- Nas amostras finais havia dez sessões online, RPCs concluídas sem timeout e
  filas principais sem backlog. Isso não homologava estabilidade ponta a ponta.

### Complemento identificado no teste em produção

Três GETs simultâneos de grupos (cinco itens cada) retornaram HTTP 200 em
aproximadamente 3,6s. Depois foram observadas sete novas recusas RPC Web.
O código revelou outro caminho: cache miss de foto chama
`IncomingAmqp.groupProfilePicture`, fora da RPC SQLite/admissão corrigida.
O erro da foto é opcional e pode ser engolido pelo controller.

Antes de alterar a fonte desse complemento, o caso foi reproduzido com
controller + IncomingAmqp reais, transporte limitado a oito e cache miss:
três GETs HTTP 200, **sete recusas exatas**, zero timeout e fila drenada. Quinze
IDs distintos também excederam o limite. Isso confirma o mecanismo, sem
atribuir por contador todas as recusas reais ao teste do operador.

A correção complementar limita/compartilha somente consultas normais de foto
(`forceRefresh=false`) no mesmo orçamento de leituras, com timeout restante.
Não muda worker/job/protocolo, não cancela trabalho publicado e não repete
mutações/refresh forçado. O complemento também foi aplicado após seus testes
e nova conferência integral das guardas; detalhes e resultados abaixo. O
primeiro hostpatch permanece válido para a recuperação/SQLite.

Complemento DEV: 63/63 testes em três suítes (grupos, IncomingAmqp e concorrência
RPC), Docker sem rede/768MiB/1CPU. Os casos antes vermelhos passaram com zero
recusas/timeout; cinco fotos compartilhadas geram cinco RPCs, quinze distintas
geram quinze RPCs de modo limitado. Refresh forçado, invalidação, isolamento
por sessão/dono/geração, prazo remanescente e erro publicado sem replay cobertos.
Somente `incoming_amqp.ts` mudou no runtime complementar; sem helper novo.

## Correções

1. Falha inicial transitória identificada retém uma instância gerenciada e seu
   backoff, sem devolver objeto offline como pronto. Leases/configuração/auth
   e identidade de lifecycle são revalidados. Desconexão manual, suspensão,
   remoção/geração/provedor/versão alterados e erro terminal cancelam o retry.
   Não há replay de mensagens, novo QR silencioso ou inflação de timeout.
2. Poda SQLite limita candidatos por índice/keyset antes do filtro; cursores
   por conexão/sessão/geração rodam entre tabelas/streams e fazem wrap. Exclusão
   pontual revalida identidade e deadline. Auth, crypto, outras sessões e
   tombstones/fences permanecem. O coordenador cede controle entre trabalhos,
   revalida após yield e adia o primeiro ciclo padrão por 60s.
3. Leituras RPC compartilham fila limitada com prazo original de 15s incluindo
   espera, respeitando tetos do transporte. `compat.get/keys` são leituras;
   mutações mantêm sua semântica anterior. Grupos/participantes limitam fan-out
   a quatro tarefas. Saturação/expiração são erros explícitos, não lista vazia.
4. Diagnóstico de transporte inclui etapas socket/Noise e tempos derivados
   limitados. Não registra URL, contexto bruto, mensagens, tokens ou chaves.

Limites: candidatos limitados não são um SLA de disco/fsync; cursores em RAM
reiniciam de modo seguro e podem repetir trabalho. Backlog de expiração grande
pode exigir muitos ciclos. Não há `VACUUM`, mudança de durabilidade ou retenção.

## Provas DEV

- Fábrica + ClientZapo reais, dependências externas simuladas: dez falhas iniciais
  seguidas de retomada sem nova demanda. Dois SDKs distintos e callbacks antigos,
  suspensão/geração/auth ausente, lease e deadline original foram cobertos.
- RPC real em fake channel: 672 grupos, três consultas concorrentes, quarenta
  participantes e uma mutação independente, sem busy/timeout do transporte e
  sem estado/bytes pendentes ao final. O relógio controlado prova deadline de
  15.000ms com timeout remanescente de 14.993ms após 7ms de espera.
- Adapter completo + SDK/Noise/Signal/SQLite reais e peer de loopback: dez
  clientes, 200 mensagens em cada direção, dez online, zero retorno prematuro,
  dez uploads PQ e dezessete keepalives. Flags PQ ativas não comprovam
  interoperabilidade KEM 1:1: o peer usa ratchet clássico. Plano de controle é
  fixture explícita, sem bootstrap RabbitMQ completo e sem contas reais.
- Compilado final em transporte Web/PQ ativado: dez clientes, 300 envios e
  300 recebimentos, perfis/versões isolados, zero retorno prematuro, dez online
  e cinco keepalives; 15,456s. Continua sem contas reais/worker completo.
- Ensaio de manutenção versionado em
  `scripts/validate-storage-maintenance-liveness.cjs`: quatro milhões de linhas
  sintéticas e dez bancos owner-local, heap JS 64MiB, cgroup 768MiB/1CPU,
  sem rede. Verificações de progresso, orçamento, preservação e limpeza no script.

O primeiro ensaio isolado de poda mediu aproximadamente 1,3s/1,3s/4,3s nas
consultas antigas, contra 1,18ms/0,56ms/8,38ms nas páginas limitadas. Não são
tempos de disco frio em produção. Uma repetição concorrente com testes pesados
foi descartada como comparação de latência, sem alterar timeouts de teste.

Repetição final do script versionado, sem outra suíte concorrente:

| Poda / 1 milhão de linhas | Antes | Depois / 250 candidatos |
| --- | ---: | ---: |
| `uno_kv` | 4.829,11ms | 1,68ms |
| `uno_hash` | 3.582,69ms | 1,33ms |
| mailbox nativa | 6.041,64ms | 7,15ms |

As quatro milhões de linhas protegidas foram preservadas. Dez DBs com 100 mil
linhas cada: ciclo total 77,41ms, maior atraso do event loop 11,79ms, treze
heartbeats durante o ciclo, zero falhas/locks restantes, heap 29MiB/RSS 107MiB.
Preparação da fixture levou 89,436s e não integra o tempo de manutenção.
Os onze DBs temporários foram removidos no `finally`; contêiner removido.

Suíte completa no Windows: 514 suítes aprovadas; dois casos de um único
instalador Linux falharam porque WSL/Bash não respondeu. O mesmo instalador,
sem mudar fontes nem timeouts, passou integralmente em Docker Linux (8/8).
Em conjunto, 5.418 testes únicos ativos aprovados por plataforma; os 42 testes
opcionais/5 suítes já desativados permanecem. A última alteração pontual de
quota foi reconferida com 63 testes SQLite; TypeScript compilado novamente.
Não se apresenta o comando monolítico Windows como verde.

Essa contagem corresponde ao primeiro pacote. O complemento de fotos teve
seu próprio conjunto de 63 testes, parcialmente sobreposto, sem somar contagens
como se fossem todos casos novos.

Uma expectativa antiga de teste exigia novo prazo cheio de 15s, ignorando a
espera; foi substituída por relógio determinístico e conferência do envelope e
prazo restante, sem enfraquecer a garantia. O ambiente WSL local também deixou
de responder a invocações de Bash; isso não autoriza reiniciar Docker/WSL ou
ampliar timeouts. A validação Linux do instalador ocorreu isoladamente, com
8/8 aprovados; futuras repetições devem manter esse isolamento.

## Aplicação e rollback

**Aplicado em produção**, preservando a imagem 4.0.50. A preparação recusou
uma primeira proposta de YAML pelo formato indentless da lista de volumes;
essa proposta nunca substituiu o Compose ativo. O gerador passou a preservar
a indentação existente e a comparação semântica confirmou apenas novos binds.

Pacote: `session-liveness-20261213T031517Z`, catorze módulos/254.665 bytes.
Arquivo `bundle.tgz`: SHA256
`b9c3ac67b8fd90848e045fae69069c36a25c686113bd89e0dbfd4e01d2329eb6`.
Backup e operações, restritos a root:
`/root/viperconnect-hostpatch-session-liveness-20261213T031517Z`.
Código read-only:
`/var/snap/docker/common/viperconnect-hostpath/session-liveness-20261213T031517Z`.
Rollback: executar `rollback.sh` no diretório de backup; repete a checagem
integral antes de restaurar apenas o Compose/código. Não restaura auth ou DB.

Uma tentativa foi bloqueada por job ativo no RabbitMQ. Após aguardar, a guarda
completa liberou a ação: 524 páginas, zero locks, VoIP livre, zero unacked.
Web, broker e worker Zapo foram recriados em 03:22:45Z, com os mesmos image IDs;
VoIP, vídeo, Redis e RabbitMQ conservaram seus container IDs. Os 14 hashes
conferem em cada processo novo. Checker integrado confirma Zapo 1.13.0,
VoIP 0.1.76/revisão `f7b12960dc3dd4b745caf0fe81296aebdfa13679`.

As dez sessões ficaram online entre 03:22:50Z e 03:23:02Z: aproximadamente
17,3s após iniciar o worker. Dez aberturas socket/Noise, sem falha inicial,
sem retry/queda registrados nessa janela. O estágio de quatro handshakes levou
mais tempo; seus tempos incluem processamento local e não isolam rede.
Primeira manutenção: 500 candidatos por sessão quando disponíveis, 15–162ms
por recibo, contra consultas antigas de até 6,7s; não é uma comparação controlada
de carga ou disco. Às 03:24:47Z havia zero erro SQL/storage/RPC, zero rejeição
RPC Web/broker, Web 70/70 e broker 129/129 concluídos. Observação inicial,
não homologação prolongada de todas as contas/chamadas reais.

Às 03:29:03Z as dez sessões continuavam online, com leases válidas; última
manutenção 8–91ms, até 500 candidatos. Filas incoming/listener/storage estavam
sem ready/unacked. Houve um aviso de ping Redis de 9.222ms no startup, sem
recorrência até a coleta: os handshakes/latências incluem processamento local,
e essa leitura não comprova lentidão do servidor Redis. O pico continua sendo
um limite observado, não uma latência eliminada pelo patch. RPC Web nessa
amostra tinha 246 concluídas e sete recusas auxiliares, tratadas no complemento
de fotos descrito acima; broker 441 concluídas, sem timeout/rejeição.

### Aplicação complementar e conferência final

Pacote: `session-liveness-pictures-20261213T033914Z`, dependente do primeiro.
`bundle.tgz` de 3.288 bytes, SHA256
`bb7a5faba99044fa0ff41a5f1ec4fbca89ced2c2d64bc1452865fa5748524d7e`.
Somente `dist/src/services/incoming_amqp.js` foi acrescentado ao runtime,
SHA256 `d342cad872beb70e60fa82a123af69928d27444f96a84e77081a4dee7b16377a`.
Backup/operações:
`/root/viperconnect-hostpatch-session-liveness-pictures-20261213T033914Z`.
Código read-only:
`/var/snap/docker/common/viperconnect-hostpath/session-liveness-pictures-20261213T033914Z`.

A nova guarda percorreu 524 páginas, sem locks, chamadas VoIP ou mensagens
unacked. Somente Web e broker foram recriados em 03:41:09Z, preservando seus
image IDs. Worker Zapo permaneceu no contêiner iniciado em 03:22:45Z; VoIP,
vídeo, Redis e RabbitMQ também não foram recriados. Os quinze hashes Web/broker
e catorze do worker foram conferidos. Compose final SHA256:
`294a86bb59bf4ec0f940945184c69f4b115d9fdca1e761f9dc7b2ee8affb8c3b`.

Três GETs autenticados concorrentes de grupos, cinco itens/página, terminaram
às 03:42:36Z: HTTP 200 nas três respostas, 6.323/6.294/6.295ms. Não houve envio
de mensagens, chamada real ou captura de áudio. A consulta usa a autenticação
já configurada, sem expor identidade de sessão, grupos ou token.

Conferência às 03:45:53Z, com métricas persistidas dos processos efetivos
(não de uma instância diagnóstica nova): Web 167/167 RPCs concluídas, broker
17/17; ambos com zero recusas, falhas, timeouts e pendências. Web registra
314 leituras coalescidas. Métricas SQL/storage dos processos atuais sem erros.
As dez sessões continuam online com leases válidas; últimos recibos de
manutenção 9–99ms e no máximo 500 candidatos examinados. Os logs do worker
até 03:46:05Z mostram dez aberturas/Noise prontos e nenhuma queda ou recuperação
de transporte registrada em aproximadamente 23 minutos. Permanece um único
aviso de ping Redis de 9.222ms no startup, sem recorrência nessa janela.
Quatro erros 403 de consulta de metadata de grupo ocorreram entre 03:23:29Z
e 03:26:31Z; isso não é erro SQL/RPC nem prova falha de conexão. Não se afirma
que todos os fluxos de grupos ou contas reais foram homologados.

Filas incoming/listener/storage/identity: zero ready/unacked e consumidores
presentes. Isso não significa RabbitMQ inteiro vazio: às 03:46:23Z havia
42.620 mensagens em `unoapi.media.delayed` e outras 1.185 em filas dead,
quarentena e uma fila legada. São contagens pontuais, sem prova de idade,
causa ou vínculo com esta intervenção. Nenhuma mensagem foi lida, removida
ou reprocessada; esse acúmulo permanece como análise separada.

Para retirar os dois patches, executar primeiro `rollback.sh` do complemento,
depois o do pacote inicial. Cada etapa revalida guardas e hash do Compose ativo,
restaura apenas sua configuração/código e recria somente seus serviços.
Nunca restaurar auth/SQLite automaticamente. Uma futura imagem integrada deve
incorporar as quinze fontes e conferir/retirar estes binds: mantê-los poderia
mascarar módulos mais novos da imagem. Nesta tarefa não houve nova imagem,
commit, push, tag ou publicação do site.

Os pacotes em `output/hostpatch-*` são entregáveis e foram preservados com seus
manifestos/operações. Fixtures sintéticas e contêineres descartáveis dos ensaios
foram removidos; contêineres DEV preexistentes não foram parados. Exceção de
limpeza já bloqueada anteriormente: diretório
`C:\Users\caita\AppData\Local\Temp\viper-sdk-fake-8ac36a8d9e7748f59115634a0907554a\package`,
204 arquivos/742.410 bytes. Preservado sem contornar o bloqueio de remoção.

O usuário autorizou conferir integralmente os mesmos bloqueios de armazenamento
quando a guarda padrão esgotou 300 páginas. A varredura somente leitura de
03:04:48Z percorreu 524 páginas, terminou integralmente e não encontrou locks.
Isso é uma observação pontual, não dispensa nova verificação de armazenamento,
chamadas internas/externas, restauração VoIP e RabbitMQ unacked antes da ação.
Nenhum lock será removido nem a guarda será desativada.

O pacote deve conter somente módulos JavaScript compilados desta correção,
manifesto SHA256 e backup restrito do Compose original. Preservar `x-base`,
âncoras/merge, imagem, ENVs e volumes. Os binds são read-only; não sobrepor SDK,
VoIP, frontend ou dados. Recriar somente Web/broker/worker Zapo necessários,
sem dependências, build ou pull. Guardar a configuração anterior e rollback
de código; nunca restaurar automaticamente um banco/auth antigo para reverter JS.

Após aplicar: conferir hashes nos processos efetivos, build/SDK/VoIP do runtime,
tempo de abertura das dez sessões, recorrência de falhas, RPCs, duração dos
ciclos de manutenção e filas. Não equiparar online ou healthcheck a entrega real.

## Documentação

Guias PT/EN de conexão, conceitos e armazenamento atualizados; OpenAPI e Postman
regenerados. Documentação local não é publicação do site. A entrega deve registrar
separadamente resultado final dos testes, aplicação observada e rollback.
