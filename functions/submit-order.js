export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const data = await request.json();
    const { customer_name, phone, address, cartItems, shippingLocation } = data;

    // Basic server-side validation
    if (!customer_name || !phone || !address || !cartItems || !Array.isArray(cartItems) || cartItems.length === 0) {
      return new Response(JSON.stringify({ error: "Missing required fields or invalid cart" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Calculate totals
    const totalItems = cartItems.reduce((sum, item) => sum + item.quantity, 0);
    const subtotal = cartItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);

    // Shipping logic: 2+ items = 0, else based on location
    const shippingCost = totalItems >= 2 ? 0 : (shippingLocation === 'dhaka' ? 80 : 120);
    const totalAmount = subtotal + shippingCost;

    const statements = [];
    const orderDate = new Date().toISOString();

    for (const item of cartItems) {
      const { quantity, product_name, id: productId } = item;

      // 1. Prepare Order Insert
      statements.push(
        env.DB.prepare(
          "INSERT INTO orders (customer_name, phone, address, quantity, product_name, order_date, total_amount) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(customer_name, phone, address, quantity, product_name, orderDate, totalAmount)
      );

      // 2. Prepare Stock Update
      statements.push(
        env.DB.prepare(
          "UPDATE products SET stock = stock - ? WHERE id = ?"
        ).bind(quantity, productId)
      );
    }

    // Execute all statements in a batch
    await env.DB.batch(statements);

    // Send Discord notification (webhook is a secret, never hardcode it)
    context.waitUntil(notifyDiscord(env, {
      customer_name, phone, address, cartItems, subtotal, shippingCost, totalAmount,
    }));

    return new Response(JSON.stringify({
      success: true,
      message: `Order placed successfully for ${phone}`
    }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

const clip = (v, max = 1000) => {
  const s = String(v ?? "").trim() || "-";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};

async function notifyDiscord(env, o) {
  const url = env.DISCORD_WEBHOOK_URL;
  if (!url) {
    console.error("Discord: DISCORD_WEBHOOK_URL is not set");
    return;
  }

  const productList = o.cartItems.map(i => `${i.product_name} (x${i.quantity})`).join(", ");

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "🎉 **New Order!**",
        embeds: [{
          color: 16733728, // #FC6E20
          fields: [
            { name: "Customer", value: clip(o.customer_name), inline: true },
            { name: "Phone", value: clip(o.phone), inline: true },
            { name: "Products", value: clip(productList), inline: false },
            { name: "Subtotal", value: `৳${o.subtotal}`, inline: true },
            { name: "Shipping", value: `৳${o.shippingCost}`, inline: true },
            { name: "Total", value: `৳${o.totalAmount}`, inline: true },
            { name: "Address", value: clip(o.address), inline: false },
          ],
          timestamp: new Date().toISOString(),
        }],
      }),
    });

    if (!res.ok) {
      console.error("Discord webhook failed:", res.status, await res.text());
    }
  } catch (err) {
    console.error("Discord webhook error:", err);
  }
}
