const categories: Record<string, string> = {
  student_created: 'Novo cadastro', student_activated: 'Acompanhamento ativado',
  student_removed: 'Aluno removido',
  student_blocked: 'Acesso bloqueado', student_unblocked: 'Acesso desbloqueado',
  access_renewed: 'Acesso renovado', access_expired: 'Acesso vencido',
  access_due: 'Vencimento próximo', workout_published: 'Ficha publicada',
  browser_request: 'Pedido de troca de navegador', security: 'Alerta de segurança',
};

async function sameSecret(candidate: string, secret: string) {
  if (candidate.length > 512 || secret.length < 32) return false;
  const encoder = new TextEncoder();
  const digests = await Promise.all([candidate, secret].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value)).then(hash => new Uint8Array(hash))
  ));
  return digests[0].reduce((diff, byte, i) => diff | (byte ^ digests[1][i]), 0) === 0;
}

type Delivery = {
  id: string;
  lease: string;
  critical: boolean;
  payload: {
    brand?: string;
    summary: {total: number; active: number; due: number; expired: number};
    events: Array<{category: string; student?: string; dueDate?: string; days?: number}>;
  };
};

function digestText(delivery: Delivery, panel: string) {
  const {brand, events, summary} = delivery.payload;
  if (delivery.critical) return 'Há um novo alerta de segurança no TRAINING. Consulte o painel em ' + panel;
  const lines = events.map(event => {
    const label = categories[event.category] || 'Atividade administrativa';
    const date = event.dueDate?.split('-').reverse().join('/');
    const timing = date ? ' — ' + date + ' (' + event.days + ' dia(s))' : '';
    return '• ' + label + (event.student ? ' — ' + event.student : '') + timing;
  });
  return [
    brand || 'TRAINING', '', 'Resumo de acompanhamento', '',
    'Alunos: ' + summary.total + ' | ativos: ' + summary.active +
      ' | a vencer em até 7 dias: ' + summary.due + ' | vencidos: ' + summary.expired,
    '', ...lines, '', 'Painel administrativo: ' + panel,
  ].join('\n');
}

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response(null, {status: 405});
  const env = (key: string) => Deno.env.get(key) ?? '';
  if (!await sameSecret(request.headers.get('x-training-cron') ?? '', env('TRAINING_DIGEST_TRIGGER_SECRET'))) {
    return new Response(null, {status: 401});
  }
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const owner = env('TRAINING_DIGEST_TRAINER_ID');
  const recipient = env('TRAINING_DIGEST_RECIPIENT');
  const from = env('TRAINING_DIGEST_FROM');
  const apiKey = env('RESEND_API_KEY');
  const origin = env('TRAINING_RENDER_ORIGIN');
  if (![url, key, owner, recipient, from, apiKey, origin].every(Boolean)) return new Response(null, {status: 503});
  const panel = new URL('/admin/', origin);
  if (panel.protocol !== 'https:' || origin !== panel.origin) return new Response(null, {status: 503});

  async function rpc(name: string, inputs: Record<string, unknown>) {
    const response = await fetch(url + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: {apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json'},
      body: JSON.stringify(inputs), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('RPC indisponível');
    }
    return await response.json();
  }

  try {
    const delivery: Delivery | null = await rpc('claim_admin_digest', {owner_id: owner});
    if (!delivery) return new Response(null, {status: 204});
    let delivered = false;
    try {
      const sent = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
          'Idempotency-Key': 'training-digest-' + delivery.id},
        body: JSON.stringify({from, to: [recipient],
          subject: delivery.critical ? 'TRAINING | Alerta de segurança' : 'TRAINING | Resumo de acompanhamento',
          text: digestText(delivery, panel.href)}),
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      delivered = sent.ok;
      await sent.body?.cancel();
    } catch {
      // A mesma chave de idempotência é reutilizada nas próximas tentativas.
    }
    await rpc('finish_admin_digest', {job: delivery.id, receipt: delivery.lease, delivered});
    return new Response(null, {status: delivered ? 204 : 502});
  } catch {
    return new Response(null, {status: 503});
  }
});
