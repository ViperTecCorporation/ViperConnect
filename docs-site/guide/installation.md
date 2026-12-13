# Instalação

> **Atualização de segurança operacional (12/12/2026):** as versões 4.0.48 e
> 4.0.49 foram retiradas após instabilidade de sessões. A 4.0.49 também apresentou
> falha de envio. O operador retornou à imagem 4.0.47. Não use 4.0.48/4.0.49 de
> caches ou digests antigos; os aliases das imagens 4.0.49 foram removidos.
> A descrição técnica dessa versão abaixo é histórica, não homologação.
> Uma próxima imagem exige isolar a regressão e validar conexão/envio reais.

Escolha o formato de implantação da Uno. A telefonia pode acompanhar a imagem
única no Docker ou usar seu pacote nativo versionado separadamente. Os dois
modos mantêm o mesmo contrato entre Uno e serviço VoIP.

## Qual opção escolher?

| Cenário | Recomendação | Motivo |
| --- | --- | --- |
| uma VPS ou ambiente de homologação | [Docker Compose](/guide/docker-compose) | menor quantidade de peças para operar |
| cluster com serviços distribuídos | [Docker Swarm](/guide/docker-swarm) | placement, overlay e atualização por serviço |
| execução sem Docker | [Linux nativo](/guide/install-native-linux) | releases imutáveis, `systemd` e rollback |
| telefonia diretamente no host | [Telefonia Linux nativa](/guide/install-voip-native-linux) | acesso previsível às portas SIP e de mídia |

Se esta é sua primeira instalação, comece por Docker Compose. Depois de o
serviço responder, siga o [início rápido](/guide/quickstart); não é necessário
ler todos os guias de implantação antes de testar a API.

## Instalador Linux oficial

Indicado para Debian 12 ou Ubuntu 24.04. O instalador prepara Node.js 24, compila
uma tag imutável, mantém releases para rollback e cria o serviço `systemd`.

[Abrir instalação nativa →](/guide/install-native-linux)

O serviço de telefonia possui um pacote `.deb` próprio, já compilado, para quem
quer manter a Uno em Docker e executar SIP/RTP/WebRTC diretamente no host.

[Abrir telefonia em Linux nativo →](/guide/install-voip-native-linux)

## Docker Compose

Indicado para execução em containers. O modelo completo inclui ViperConnect,
Valkey, RabbitMQ, persistência, healthchecks e publicação local para o proxy de
borda.

[Abrir Docker Compose →](/guide/docker-compose)

## Docker Swarm

Indicado para cluster Swarm. Os modelos próprios usam redes overlay, placement
para dados e telefonia, labels do Traefik no nível correto e publicação
host-mode das portas individuais, com faixas compactas para mídia RTP/WebRTC.

[Abrir Docker Swarm →](/guide/docker-swarm)

## Requisitos de infraestrutura

| Recurso | Mínimo recomendado |
| --- | --- |
| CPU | 2 núcleos |
| Memória | 4 GB durante o build nativo |
| Banco de estado | Valkey 9 ou Redis compatível |
| Fila | RabbitMQ 4 |
| Porta HTTP | `9876` |

Não publique Valkey ou RabbitMQ na internet. O TLS e o domínio devem permanecer
no proxy de borda.

## Critério de conclusão

Antes de integrar, confirme que a API responde em HTTPS, `/sessions` aceita o
token, os volumes são persistentes e os workers necessários estão saudáveis.
Telefonia e worker de vídeo podem ser validados separadamente do primeiro envio
de texto.

## Versão Web acompanha o SDK

O padrão atual é `WA_VERSION` da Zapo instalada: **1.13.0** anuncia
`2.3000.1055156383`. Novas atualizações da dependência acompanham o padrão
do SDK, sem outra revisão fixa no ViperConnect. A recuperação 405 permanece
ativa para Web; Mobile Primary mantém `deviceInfo.appVersion`.

Override opcional no **worker Zapo** (não basta definir no container web):

```yaml
environment:
  ZAPO_WEB_VERSION: "2.3000.1055156383"
```

Ausente/vazio usa o SDK. No Linux nativo, use a mesma ENV no serviço do worker.
Recrie/reinicie o worker para ler uma ENV alterada. O valor salvo na sessão no
Manager tem prioridade. Para seguir o SDK, deixe tanto esse campo quanto a ENV
vazios; atualizar a dependência não apaga overrides existentes. Com recuperação
ativa, a versão manual é inicial, não um pin absoluto. Veja
[versão e reconexão](/guide/concepts#versão-whatsapp-e-reconexão).

## Versão 4.0.50 — imagem unificada

O checkout de release integra **Zapo 1.13.0**, stores Redis/SQLite **1.4.0**,
plugin próprio **1.0.0-viper.7** e **VoIP 0.1.76** na revisão imutável
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`. As imagens de aplicação e documentação
usam a tag `4.0.50`; disponibilidade depende do workflow concluído e do manifesto.
Inclui RPC reutilizável/limitado, migração e backups PQ, confirmação de mídia
por stream e atendimento WebRTC idempotente. Não publica ViperChat ou apps.
Backup anterior e homologação real continuam necessários; após uso de PQ,
downgrade de imagem não garante rollback. A publicação não atualiza a VPS.

As versões 4.0.48/4.0.49 foram retiradas. A 4.0.50 acrescenta a correção do bloqueio
de respostas IQ atrás de manutenção PQ/status, preservando os limites e a origem
Noise, além da deduplicação de recuperação 405 e inicialização concorrente.
O bloqueio foi reproduzido em DEV; isso não prova todos os episódios anteriores.
Homologue uma sessão antes de ampliar o uso e retire hostpaths de código antigo
que ocultem os componentes da imagem. Mais detalhes em
[isolamento e diagnóstico](/guide/concepts#isolamento-e-diagnóstico-do-transporte).

## Versão 4.0.46

Integra **Zapo 1.12.2**, plugin **1.0.0-viper.7** e **VoIP 0.1.74**, fixado
na revisão `3106becc02063c0aa556030540463e1cdbdafb16`. Inclui contagem do cache
de contatos e replicação SQLite para ViperERP, backup em worker thread,
recepção/webhook de sticker com áudio e chamadas/gravação/transferência cega
entre ramais SIP e WebRTC. Envio de sticker com áudio permanece futuro.

Use `ghcr.io/viperteccorporation/viperconnect:4.0.46` em todos os papéis da
stack e `ghcr.io/viperteccorporation/viperconnect-docs:4.0.46` para o site.
Antes de aplicar, confira os workflows e a
[conferência dos 12 hostpaths de código](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.46/docs/release-4.0.46.md).
Essas correções estão no código da imagem nova: não a sobreponha com os
overlays antigos. Preserve volumes SQLite, Redis e VoIP. Publicação não faz
deploy, não instala o agente de controle de serviços e não homologa aparelhos.

A imagem unificada 4.0.45 foi bloqueada pela validação de gravação antes da
publicação. Use a 4.0.46: o backend opcional de histórico JSON no VoIP agora
publica o arquivo completo por substituição atômica, sem expor escrita parcial
às consultas. O backend padrão SQLite não usa essa escrita JSON.

## Versão 4.0.44

A 4.0.44 inicia com WhatsApp Web `2.3000.1054816457`, aceita override no Manager
ou `ZAPO_WEB_VERSION` e habilita recuperação 405 da Zapo sem reconexão paralela.
Mobile Primary mantém sua política e versão persistida, sem override Web. A verificação de
backup SQLite usa readback por streaming, sem um segundo arquivo de restore;
restauração real continua exigindo `quick_check`. O plugin VoIP `.7` melhora a
seleção do dispositivo SRTP e inclui diagnóstico limitado, sem comprovar que
todos os casos de silêncio estejam resolvidos.

Integra Zapo **1.11.0**, plugin **1.0.0-viper.7** e serviço VoIP **0.1.72**,
revisão imutável `5c1c3847feaa8f104140a94ffa00175e855a5746`. O serviço separado
tem o mesmo runtime SIP/WebRTC/RTP da 0.1.71; a mudança SRTP está no worker.
Veja as [notas da versão](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.44/docs/release-4.0.44.md)
e a [release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.44).
Publicar não faz deploy nem remove hostpaths. Antes de implantar, confira os
workflows e retire de forma coordenada somente os overlays equivalentes já
incorporados, preservando dados, backups e rollback.

## Versão 4.0.43

A 4.0.43 consolida SQLite e migrações, corrige os cards de instâncias antigas e
adiciona logs filtrados/exportáveis e reinício confirmado no detalhe de cada
serviço. O controle exige agente separado com alvos permitidos, Docker
standalone ou Linux/systemd; não suporta Swarm e não executa comandos livres.
Veja o [gerenciador de recursos](/guide/resource-metrics).

O caminho Docker padrão do SQLite é `/home/u/app/session-data`, com escrita
para o usuário da imagem. Caminhos explícitos e volumes legados são preservados;
sem persistência válida, novas sessões seguem em Redis com alerta no painel.
Redis continua obrigatório. Backups SQLite são habilitados por padrão quando
há S3 configurado; `SESSION_STORAGE_BACKUP_ENABLED=false` desliga a agenda.
Backup global Redis continua sendo uma configuração independente e opt-in.
Veja [armazenamento e backup](/guide/session-storage).

Mantém Zapo **1.11.0** e VoIP **0.1.71**, revisão
`b56747dbbc79a10c76e836c631b51cb63934b11c`. Consulte as
[notas da versão](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.43/docs/release-4.0.43.md)
e os workflows na
[release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.43).
Publicação não faz deploy nem remove hostpaths. Correções somente documentais
podem reconstruir `viperconnect-docs:4.0.43` pela ação manual
**Documentation Docker Image**, com `image_version=4.0.43`, igual ao `package.json`,
sem mover a tag Git nem alterar a imagem da aplicação.

## Versão 4.0.42

A 4.0.42 reúne armazenamento SQLite por sessão, migração controlada, métricas,
explorador administrativo e backup/restauração S3 de sessões e da base VoIP.
Novas sessões usam SQLite somente com volume persistente e capacidade válidos;
sem isso continuam no Redis, com alerta no painel. Redis permanece obrigatório
para coordenação, autenticação e configuração compartilhada. Sessões Redis
existentes não são migradas automaticamente.

O workflow da imagem unificada fixa o VoIP **0.1.71** na revisão
`b56747dbbc79a10c76e836c631b51cb63934b11c`, incluindo recuperação de chamadas
nativas. O aviso de reconexão também exige aplicativos compatíveis atualizados.
Veja [armazenamento por sessão](/guide/session-storage),
[backups VoIP](/guide/voip-backups) e as
[notas da versão](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.42/docs/release-4.0.42.md).
Confira os workflows e os artefatos na
[release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.42)
antes de implantar. Publicação não faz deploy em produção nem remove hostpaths.
Correções somente documentais podem reconstruir `viperconnect-docs:4.0.42`
pela ação manual **Documentation Docker Image**, com `image_version=4.0.42`;
o valor deve coincidir com `package.json`. Isso não move a tag Git nem a imagem
da aplicação; a imagem documental identifica sua própria revisão nas labels.

## Versão 4.0.41

A 4.0.41 atualiza a Zapo para 1.11.0 e inclui recuperação de criptografia por
contato, marcação de encaminhamento, edição de legendas e correções de vínculo
Mobile Primary. Mantém o serviço VoIP 0.1.69 e sua revisão fixada.
As [notas da versão](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.41/docs/release-4.0.41.md)
detalham limites e a revisão dos quatro hostpaths de vínculo antes de atualizar.
Publicação não faz deploy, migra dados nem comprova conclusão no aparelho.

## Homologação integrada 4.0.40

A entrega `ViperConnect 4.0.40` incorpora o serviço VoIP `0.1.69`, com revisão
fixada no build. As [notas da entrega](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.40/docs/release-4.0.40-viperchat38.md)
descrevem os contratos, a revisão incorporada e os limites da homologação.

Existe uma limitação conhecida no addon `@roamhq/wrtc` `0.10.0`: um teste
isolado reproduziu `SIGSEGV` na finalização natural do processo, depois de
confirmar áudio bidirecional. A publicação para homologação foi autorizada
mantendo a biblioteca atual; a falha de encerramento não está corrigida. Não
foi constatada relação com as chamadas validadas por hostpath ou com o atraso
de áudio em rede móvel. Publicar uma imagem não aplica mudanças na instalação.

Se a homologação revelar impacto, um fork poderá ser avaliado com testes de
finalização e mídia; nenhum fork ou troca de SDK integra esta entrega.
