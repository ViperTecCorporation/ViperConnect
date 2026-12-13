# Intelbras/1005: diagnóstico e reserva DHCP — 01/12/2026

## Escopo e autorização

O usuário relatou perda intermitente de serviço SIP, informou o endereço
`192.168.0.126` e autorizou consulta do telefone. Posteriormente pediu conferir
o pool DHCP da MikroTik e reservar o IP. Credenciais não constam neste relatório.

## Identificação e estado observado

- Telefone: ramal `1005`, MAC `CC:81:30:18:A9:60`, firmware `5.0.8`.
- O identificador interno do produto é `tip125`; não usar isso isoladamente
  para escolher firmware de outro modelo. A versão 5.0.8 consta no changelog
  oficial da família TIP 120i/125i.
- IP por DHCP, IPv4, gateway `192.168.0.1`.
- Conta ativa usa `sip.vipertec.net:5060`, UDP, renovação de 60 s,
  rport habilitado, Keep Alive desabilitado.
- DNS configurado manualmente: `1.1.1.1` e `8.8.8.8`, sobrepondo o DNS
  `192.168.0.1` oferecido pelo DHCP.
- No período estável, o servidor recebeu renovações aproximadamente a cada
  30 s. Captura limitada a sinalização confirmou REGISTER → 401 → REGISTER →
  200, com Contact do próprio telefone e validade de 60 s. O 401 seguido
  de autenticação bem-sucedida não foi classificado como falha de senha.
- Não foi gravado áudio nem criado arquivo de captura de pacotes. A saída
  foi limitada a metadados do registro, sem cabeçalhos de autenticação.

## Interrupções anteriores

Horários America/Cuiaba, em 01/12/2026:

| Último registro válido | Próximo registro válido | Intervalo aproximado |
| --- | --- | --- |
| 07:19:38 | 07:30:22 | 10 min 44 s |
| 07:30:52 | 08:09:43 | 38 min 51 s |
| 08:26:55 | 08:30:20 | 3 min 25 s |
| 08:32:01 | 08:40:17 | 8 min 16 s |
| 08:49:18 | 08:55:48 | 6 min 30 s |

Nos maiores intervalos não apareceram pedidos de renovação desse endpoint
na central, salvo mensagens pontuais perto do início/fim. A identificação SIP
mudou após as interrupções. Isso não prova sozinho reinício do hardware:
também pode ocorrer ao reiniciar o agente SIP ou restabelecer a rede.

A central estava sem reinícios desde 29/11 às 20h55 locais. O usuário
esclareceu que reiniciou manualmente o telefone por conflito de IP às 08h39.
A MikroTik registrou desatribuição às 08h39min02s e atribuição às 08h39min47s;
o uptime informado pelo aparelho é compatível com esse reinício manual.
Ele não foi tratado como reinício espontâneo ou defeito comprovado de energia.

## Conferência da rede

- `dhcp1`, interface `RedeLocal`, rede `192.168.0.0/24`.
- Pool `dhcp_pool2`: `192.168.0.100–192.168.0.149`, 50 endereços.
- No momento da consulta: 35 alocações no pool, 38 leases bound no dhcp1
  incluindo reservas; zero leases marcados como conflict.
- Lease global: 10 minutos. Não foi alterado.
- O outro servidor DHCP usa outra interface/rede; não foi encontrada
  sobreposição dos pools consultados.
- ARP da RB, do servidor e do Windows apontava o IP atual para o mesmo MAC
  do Intelbras. Cinco sondas ARP responderam por esse único MAC. Isso não
  demonstra ausência de um conflito passado ou de um equipamento desligado.
- SIP ALG já estava desabilitado. Não foi alterado.
- O nome SIP resolve publicamente para `45.224.94.232`; a RB aplica regras
  de hairpin para a central `192.168.0.50`. A entrada DNS local para o nome
  SIP está desabilitada. O telefone depende de DNS externo + hairpin mesmo
  estando na mesma LAN da central.

## Alteração aplicada

Após validar que havia exatamente um lease bound para o IP/MAC esperado,
foi convertido apenas esse lease de dinâmico para estático:

- Servidor: `dhcp1`.
- IP reservado: `192.168.0.126`.
- MAC: `CC:81:30:18:A9:60`.
- Identificador do lease na sessão: `*8C95`.
- Client-id preservado: `1:cc:81:30:18:a9:60`.
- Comentário: `Intelbras TIP125i - ramal 1005`.
- Antes: `dynamic=true`, bound. Depois: `dynamic=false`, bound.

Não foram modificados IP, senha ou configuração SIP do telefone, regras
NAT/firewall, faixa do pool, DNS, ARP estático, lease global ou outros leases.
Não houve reinício, liberação forçada ou renovação forçada de clientes.
O lease permaneceu bound e houve nova renovação DHCP após a reserva.
Também foram observadas renovações SIP às 09h18min50s, 09h19min20s e
09h19min50s, depois da conversão. O painel do aparelho continuou informando
status `200` para a primeira conta.

Uma reserva impede que o DHCP aloque esse IP a outro cliente, mas não impede
que alguém configure manualmente o mesmo IP em outro equipamento. Não foi
declarada correção definitiva das quedas SIP apenas por criar a reserva.

## Próximo isolamento, ainda não aplicado

Se houver nova perda SIP, testar apenas esse telefone diretamente contra
`192.168.0.50:5060` e avaliar Keep Alive OPTIONS, preservando a conta/senha.
Isso remove DNS externo e hairpin do teste. Alterar esses campos exige nova
autorização: o acesso ao painel nesta etapa foi somente leitura.

Não foi feito upgrade de firmware. O changelog 5.1.0 descreve recuperação
do servidor web, não uma correção comprovada para esta ocorrência SIP.

Fontes primárias:

- https://manual.mikrotik.com/docs/network-management/dhcp/server/
- https://www.rfc-editor.org/rfc/rfc3261 (10.2.4 e 10.2.7)
- https://backend.intelbras.com/sites/default/files/2026-02/Manual_TIP%20125I_bilingue_01-26_site.pdf
- https://backend.intelbras.com/sites/default/files/2026-08/CHANGELOG%20TIP125i_0.pdf
