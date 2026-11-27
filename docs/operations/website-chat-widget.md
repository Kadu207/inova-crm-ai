# Botão de chat no site Inova TI

Inbox Chatwoot **Website** (account 1). O site público `https://inovatitech.com.br` não está neste repositório: cole o snippet no layout global, antes de `</body>`.

## Criar a inbox

No Chatwoot `chat-crm`:

1. Settings → Inboxes → Add Inbox → Website.
2. Nome: **Site Inova TI**.
3. Website domain: `inovatitech.com.br`.
4. Cor do widget: `#E85D04` (flame). Mensagem: `Olá! Como a Inova TI pode ajudar?`.
5. Membros: mesmo time **Atendimento**.
6. Webhook da account já aponta para n8n `lead-inbound` — não crie outro fluxo.

## Snippet

Substitua `WEBSITE_TOKEN` pelo token da inbox.

```html
<script>
  window.chatwootSettings = {
    position: 'right',
    type: 'expanded_bubble',
    launcherTitle: 'Fale conosco',
  };
  (function (d, t) {
    var BASE_URL = 'https://chat-crm.inovatitech.com.br';
    var g = d.createElement(t),
      s = d.getElementsByTagName(t)[0];
    g.src = BASE_URL + '/packs/js/sdk.js';
    g.async = true;
    s.parentNode.insertBefore(g, s);
    g.onload = function () {
      window.chatwootSDK.run({ websiteToken: 'WEBSITE_TOKEN', baseUrl: BASE_URL });
    };
  })(document, 'script');
</script>
```

Mensagens caem em `/atendimento` com filtro **Site** (`channel=web`). Resposta só no Chatwoot.
