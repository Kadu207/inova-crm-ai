---
name: inova-deploy-vps
description: Deploy de imagens CI na VPS com trava na primeira falha.
---

# Deploy VPS validado

1. Confirmar SHA mergeado e build de imagens verde.
2. Bloco único, paginador desligado, exit code conferido a cada comando.
3. Baixar artefato, conferir SHA dentro dele, só então enviar.
4. Recriar com compose base + overlay VPS, perfil apps, imagem CI explícita; um serviço só com --no-deps.
5. Migration como dono do banco, re-grant mínimo ao papel restrito.
6. Provar saúde pública e a função alterada; marcador final com o SHA.

Critério de pronto: especificação registrada, teste falhando antes e verde depois, evidência real (log/saída/produção), aprovação agrupada com o dono presente.
