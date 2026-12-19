# Plano: tronco SIP de operadora e fallback WhatsApp → telefonia convencional

Registrado em 14/12/2026, America/Cuiaba. Status: planejado, não implementado.

## Decisões do usuário

- Adicionar entrada e saída de chamadas convencionais por uma linha virtual SIP
  vinculada à empresa, sem depender da rede WhatsApp.
- Para saída, tentar WhatsApp primeiro e, conforme prioridade e regras explícitas,
  usar a linha convencional da mesma empresa se a primeira tentativa não completar.
- Habilitação opcional; não modificar o comportamento das instalações existentes.
- Partir de um perfil SIP interoperável, com ajustes por operadora posteriormente.
  O modelo esperado é domínio/servidor + usuário + senha; operadora ainda desconhecida.
- Pausar implementação para retomar primeiro a investigação do HTTP 422 do cliente.

## Situação atual verificada

No checkout irmão `unoapi-voip-service`, revisão observada `f7b1296`, versão
`0.1.76`, `voice_router.ts` seleciona rotas internas ou WhatsApp. O handler externo
em `zapo_bridge_call_service.ts` exige `route.kind === 'whatsapp'`.

O `sipEndpointMode: trunk` atual permite vários diálogos de um PABX registrado
na nossa central. Não é um cadastro de operadora para terminar chamadas na rede
telefônica. O novo recurso exige adapter de sinalização e mídia, orquestração e
configuração próprios; não basta mudar esse campo ou apontar um domínio.

## Perfil inicial proposto, configurável

Não prometer compatibilidade com a maioria das operadoras sem ensaios reais.
Adotar protocolos documentados e testar uma matriz de perfis:

- SIP 2.0, REGISTER com renovação e autenticação Digest; tratar 401/407, expiração,
  desafio de autenticação e atualização de nonce sem loops de login.
- Separar domínio SIP, registrar, proxy de saída, usuário SIP, usuário de
  autenticação e realm opcional. Alguns podem coincidir, mas não assumir isso.
- Transporte e porta configuráveis: perfil inicial UDP/5060; TCP e TLS/5061
  previstos na matriz, sem anunciar suporte antes de adapter e testes. Não
  reduzir TLS para UDP automaticamente nem ignorar validação de certificado.
- Identidade de saída e DIDs configurados conforme a autorização da operadora;
  sem spoofing, interpretação de LID como telefone ou alteração cega do nono dígito.
- Base de áudio G.711 PCMA/PCMU, negociada via SDP; WebRTC exige ponte apropriada
  para o áudio do tronco. Não prometer G.729, Opus ou transcoding não implementado.
- DTMF por `telephone-event` negociado (RFC 4733, frequentemente rotulado RFC2833).
  Não fixar payload numérico universal; SIP INFO somente por perfil validado.
- Configurar NAT, endereço anunciado e RTP/RTCP, mantendo política de rede atual.
  Keepalive e renovação de registro não equivalem a prova de mídia funcional.
- Reconexão com backoff/jitter limitado e estado visível; evitar tempestade de
  REGISTER, perda definitiva silenciosa e troca de cliente sem necessidade.

## Modelo de configuração e painel

- Coleção de troncos de operadora por `companyId`, distinta das contas Zapo e
  dos ramais. Rotas e grupos não podem referenciar recursos de outra empresa.
- Controles independentes, inicialmente desligados: tronco ativo, receber,
  originar e permitir fallback. Salvar cadastro não deve iniciar registro nem
  realizar chamadas se os controles estiverem desligados.
- Provedor/domínio, transporte, porta, credenciais, DIDs, identificação de saída,
  codecs, DTMF, capacidade, política de registro e timeouts ajustáveis.
- Reutilizar prioridades e prefixos sem quebrar seleção explícita atual. Uma
  rota forçada por prefixo não poderá mudar de canal sem regra que autorize isso.
- Permissões por ramal/grupo, destinos autorizados e limites de duração e canais.
  Definir bloqueios para destinos premium/internacionais e números curtos; não
  tratar emergência como chamada comum ou prometer encaminhamento de emergência.
- Painel desktop/mobile com status de registro, última falha saneada, rotas de
  entrada/saída, prioridade e simulador de decisão sem ligar.
- API administrativa sem retorno de segredos: campo vazio mantém a chave;
  remoção exige intenção explícita. Definir proteção em repouso e em backup,
  não apenas mascaramento no frontend; nunca expor senha em logs/eventos.

## Saída e prevenção de chamadas duplicadas

1. Resolver a empresa e validar permissões, destino, prioridade e capacidade.
2. Criar uma operação lógica com tentativas sequenciais e identificadores próprios.
3. Tentar WhatsApp conforme a regra aprovada e orçamento de tempo configurado.
4. Avançar para SIP apenas por falha elegível, comprovada e anterior ao atendimento,
   após confirmar o encerramento da tentativa anterior.
5. Manter uma única tentativa vencedora e impedir loops ou duas redes tocando ao
   mesmo tempo. Desligamento da origem cancela a operação e impede nova tentativa.

Proposta conservadora: linha WhatsApp indisponível antes de originar, falta de
capacidade e destino comprovadamente sem suporte podem ser elegíveis, sujeitos
às permissões. Erros de autorização, destino bloqueado ou inválido não habilitam
fallback. Ocupado, recusado e não atendido têm regras separadas, desligadas por
padrão. Resultado incerto, timeout sem confirmação de término, áudio mudo ou
falha após atendimento nunca justificam originar automaticamente outra chamada.

Timeout não é prova de rejeição. Tratar respostas tardias e corrida entre
cancelamento e aceite: CANCEL não encerra diálogo SIP já aceito; nesse caso,
aplicar ACK/BYE conforme o protocolo. Sem confirmação segura, falhar fechado.
Não fazer fallback inverso SIP → WhatsApp nem migração de chamada atendida.

## Entrada pela linha convencional

- Identificar o tronco pela origem/autenticação autorizada e mapear o DID para
  empresa e rota de entrada explicitamente configurados. Não confiar apenas em
  From/To/domínio apresentados por um INVITE externo.
- Respeitar grupos, ramais, prioridades de toque, horários, capacidade e regras de
  ocupado/não atendimento. SIP e WebRTC/nativos devem poder atender.
- Primeiro aceite válido vence; cancelar outros dispositivos/ramais e preservar
  `answered_elsewhere`, inclusive com respostas atrasadas de iOS/Android/Web.
- Validar áudio bidirecional, early media, DTMF, espera, transferências assistida
  e cega, desligamento de qualquer lado e liberação dos recursos.
- Não depender de sessão Zapo online para uma chamada puramente convencional.

## Histórico, gravação, IA e ViperChat

Separar a chamada lógica das pernas/tentativas e identificar o canal e o tronco,
com empresa, horários, resultado e causa saneada. Nunca atribuir uma chamada
convencional a uma conta WhatsApp só para satisfazer tipos existentes.

Adaptar gravação, relatório administrativo, transcrição/resumo por empresa e
eventos ViperChat. Preservar eventos e IDs existentes, idempotência e contratos
de chamadas atuais; eventual novo contrato exige documentação e coordenação
com ViperChat. Entrega de evento não prova persistência na conversa. Não enviar
gravações de tentativas sem áudio como se fossem chamadas concluídas.

## Etapas e critérios de aceite

1. Mapear estado atual; separar interfaces de tentativa/transporte sem refatoração
   ampla. Atualizar AGENTS do VoIP para explicitar a nova arquitetura quando
   efetivamente implementada, preservando o caminho Zapo existente.
2. Implementar política pura e simulador: opcionalidade, prioridade, autorização,
   isolamento entre empresas, destinos, capacidade e classificação de falhas.
3. Implementar adapter SIP com operadora simulada: REGISTER/401/407, nonce,
   renovação, perda e retorno da rede, backoff, rejeição e limites.
4. Implementar entrada e saída, mídia e desligamento; testar SIP↔SIP e
   WebRTC↔SIP, codecs/SDP, RTP bidirecional, DTMF, hold, transferências,
   180/183/200, CANCEL, BYE, retransmissões e aceite tardio.
5. Testar fallback sem duplicidade, cancelamento do originador, falha de mídia
   após atendimento sem rediscagem, falta de canal e concorrência entre empresas.
6. Testar gravação/IA/eventos, painel desktop/mobile, migração de configuração
   antiga, credenciais protegidas e rollback com recurso desligado.
7. Executar typecheck, testes e build de ambos os projetos; atualizar guias PT/EN,
   OpenAPI/Postman e validadores quando API/recurso forem implementados.
8. Só depois, ensaio real com operadora, destinos e custos autorizados. Sem
   deploy, restart, mudança de DNS/firewall, publicação ou chamada paga implícitos.

Aceite inicial: todos os controles desligados mantêm o comportamento atual;
tronco opera independentemente da Zapo; nenhum cruzamento de empresas, tentativa
duplicada ou fallback após atendimento; estados e falhas observáveis sem segredos.
Testes sintéticos não substituem homologação com a operadora real.

## Pendências para retomada

Operadora e perfil exato; transporte exigido; DID e formato de discagem; caller ID
permitido; canais simultâneos e limites; comportamento de transferência; regras
finais para fallback e orçamento de tempo; ambiente e destinos de teste real.
Sem credenciais reais neste documento. Sem promessa de data ou de suporte universal.

Antes de retomar este plano, concluir a análise do 422 conforme
`docs/diagnostics/client-connection-422-synthetic-20261214.md`; o usuário trouxe
agora a resposta real de validação de `provider_config`, ainda sem causa técnica
raiz confirmada no cliente.

## Referências técnicas

- [RFC 3261 — SIP, registro, autenticação, diálogos e cancelamento](https://www.rfc-editor.org/rfc/rfc3261.html)
- [RFC 3551 — perfil RTP e PCMA/PCMU](https://www.rfc-editor.org/rfc/rfc3551.html)
- [RFC 4733 — DTMF por RTP, substitui RFC 2833](https://www.rfc-editor.org/rfc/rfc4733.html)

Os parâmetros acima são uma proposta configurável; as RFCs não comprovam o
perfil de uma operadora nem a compatibilidade do nosso código atual com ele.
