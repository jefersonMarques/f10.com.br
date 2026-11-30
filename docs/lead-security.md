# Proteção dos formulários públicos

Os endpoints POST /api/whatsapp-lead, /api/contact/lead e /api/contact-modal compartilham a validação de campos, o limite de 16 KiB e os limites de 5 requisições por IP por minuto e 3 por telefone normalizado em 10 minutos.

O limite por IP usa exclusivamente getClientAddress() do adapter-node. Em produção, configure o proxy reverso para sobrescrever X-Real-IP com $remote_addr, o processo Node com ADDRESS_HEADER=X-Real-IP e garanta que a porta do Node não seja acessível diretamente pela internet. Não aceite um cabeçalho de IP fornecido pelo cliente sem sobrescrita pelo proxy. Se houver outro proxy confiável na frente do Nginx, configure a resolução do endereço real com as redes confiáveis antes de habilitar a opção.

Quando o endereço não puder ser resolvido ou for loopback, privado ou link-local, aplica-se um limite compartilhado de contingência de 60 requisições por minuto, além do limite por telefone. Monitore esse cenário pelos logs [lead-security]. O registro de rejeições é limitado a 60 por minuto para evitar inundação dos logs. Os contadores expiram automaticamente, têm capacidade limitada e são reiniciados com o processo.

No Nginx, limite client_max_body_size a 16k apenas nas três rotas públicas de captação; mantenha os limites existentes para uploads e demais serviços. Configure o rate limiting por IP no Nginx se houver mais de uma instância Node. Não altere o limite global de uploads.

Os contadores e a fila de escrita de backups são locais ao processo Node. Não executar múltiplos escritores para os mesmos arquivos JSON sem coordenação compartilhada. Se um backup estiver corrompido, a gravação falha sem apagar seu conteúdo. A escrita atômica exige permissão de escrita no diretório de dados.

A resposta pública de sucesso permanece HTTP 200 com {"ok":true}. Os detalhes das integrações permanecem no servidor. A proteção não substitui consultas SQL parametrizadas nas integrações de destino.

Teste local: node --test tests/leadSecurity.test.mjs
Verificação geral: npm run check && npm run build
