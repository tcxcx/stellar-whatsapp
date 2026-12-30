import type { AppMessages } from '@stellar-whatsapp/i18n';
import type { ApprovalPreviewBlock, UiSpec } from './json-render';

type Renderer = {
  render: (
    spec: UiSpec,
    messages: AppMessages,
    details?: Readonly<Record<string, string>>
  ) => string;
};

type Resource = {
  readonly uri: string;
  readonly approvalId?: string;
  subscriptionId?: string;
  requestId?: string;
  queued?: boolean;
  failed?: boolean;
};

export function connectMcpView(
  renderer: Renderer,
  messages: AppMessages,
  initialUri: string,
  whatsappNumber: string | null
) {
  if (window.parent === window) return;
  const main = document.querySelector('main')!;
  const refresh = document.querySelector<HTMLButtonElement>('#pasillo-refresh')!;
  const review = document.querySelector<HTMLButtonElement>('#pasillo-review')!;
  const back = document.querySelector<HTMLButtonElement>('#pasillo-back')!;
  const pageButton = document.querySelector<HTMLButtonElement>('#pasillo-next')!;
  let nextUri = '';
  let expires: ReturnType<typeof setTimeout> | undefined;
  let snapshot: UiSpec | undefined;
  const stack: (string | UiSpec)[] = [];
  const connect = document.querySelector<HTMLButtonElement>('#pasillo-connect')!;
  const status = document.querySelector<HTMLElement>('#pasillo-status')!;
  const initial = document.querySelector<HTMLElement>('#pasillo-ui-spec')!;
  const number = whatsappNumber?.replace(/^\+/, '');
  const translations = {
    en: {
      moneyLocale: 'en-US',
      next: 'Next',
      codeEnded: 'Payment code expired',
      tryAgain: 'Refresh to check the current status.',
      unavailableResult: 'Unable to display this result',
      failed: 'Check the response in your conversation.',
      canceled: 'Request canceled',
      noAction: 'No further action is needed.',
      noMatch: 'No matching record',
      reference: 'Check the reference and connected wallet.',
      large: 'Large result',
      openResult: 'Open the secure result in this conversation.',
      result: 'Result available',
      viewResult: 'View the tool output in this conversation.',
      back: 'Back',
      detail: 'Details',
      statusHeader: 'Status',
      refresh: 'Refresh',
      message: 'Review WhatsApp message',
      fxAlert: 'Review rate alert',
      fxConsent: 'Confirm this one-time WhatsApp alert in your wallet.',
      review: 'Review with passkey',
      verify: 'Verify identity',
      wallet: 'Open wallet',
      pickup: 'View pickup reference',
      ramp: 'Continue with provider',
      receipt: 'View receipt',
      expired: 'Review expired. Request a new one.',
      openFailed: 'Could not open the link. Try again.',
      checkReview: 'Check the latest status in Pasillo.',
      partial: 'Some requests failed',
      checkActions: 'Review the available actions before trying again.',
      updating: 'Updating…',
      stale: 'Update unavailable. Last result shown.',
      connect: 'Connect your wallet',
      link: 'Authorize your WhatsApp number in Pasillo.',
      balance: 'Balances',
      primary: 'Main account',
      secondary: 'View-only account',
      savings: 'Savings',
      unavailable: 'Unavailable',
    },
    es: {
      moneyLocale: 'es-EC',
      next: 'Siguiente',
      codeEnded: 'Código de pago vencido',
      tryAgain: 'Actualiza para comprobar el estado.',
      unavailableResult: 'No se pudo mostrar el resultado',
      failed: 'Revisa la respuesta en tu conversación.',
      canceled: 'Solicitud cancelada',
      noAction: 'No necesitas hacer nada más.',
      noMatch: 'No hay coincidencias',
      reference: 'Comprueba la referencia y la billetera conectada.',
      large: 'Resultado extenso',
      openResult: 'Abre el resultado seguro en esta conversación.',
      result: 'Resultado disponible',
      viewResult: 'Revisa el resultado en esta conversación.',
      back: 'Volver',
      detail: 'Ver detalles',
      statusHeader: 'Estado',
      refresh: 'Actualizar',
      message: 'Revisar mensaje de WhatsApp',
      fxAlert: 'Revisar alerta de cambio',
      fxConsent: 'Confirma en tu billetera para recibir un aviso por WhatsApp.',
      review: 'Revisar con llave de acceso',
      verify: 'Verificar identidad',
      wallet: 'Abrir billetera',
      pickup: 'Ver referencia de retiro',
      ramp: 'Continuar con el proveedor',
      receipt: 'Ver comprobante',
      expired: 'La autorización venció. Solicita otra.',
      openFailed: 'No se pudo abrir el enlace. Inténtalo de nuevo.',
      checkReview: 'Consulta el estado actual en Pasillo.',
      partial: 'Algunas solicitudes fallaron',
      checkActions: 'Revisa las acciones disponibles antes de volver a intentarlo.',
      updating: 'Actualizando…',
      stale: 'No se pudo actualizar. Se muestra el último resultado.',
      connect: 'Conecta tu cuenta',
      link: 'Autoriza tu número de WhatsApp en Pasillo.',
      balance: 'Saldos',
      primary: 'Cuenta principal',
      secondary: 'Cuenta de solo consulta',
      savings: 'Ahorros',
      unavailable: 'No disponible',
    },
    pt: {
      moneyLocale: 'pt-BR',
      next: 'Próxima',
      codeEnded: 'Código de pagamento expirado',
      tryAgain: 'Atualize para conferir o status.',
      unavailableResult: 'Não foi possível exibir o resultado',
      failed: 'Verifique a resposta na sua conversa.',
      canceled: 'Solicitação cancelada',
      noAction: 'Não é preciso fazer mais nada.',
      noMatch: 'Nenhum registro encontrado',
      reference: 'Verifique a referência e a carteira conectada.',
      large: 'Resultado grande',
      openResult: 'Abra o resultado seguro nesta conversa.',
      result: 'Resultado disponível',
      viewResult: 'Veja o resultado nesta conversa.',
      back: 'Voltar',
      detail: 'Ver detalhes',
      statusHeader: 'Status',
      refresh: 'Atualizar',
      message: 'Revisar mensagem do WhatsApp',
      fxAlert: 'Revisar alerta de câmbio',
      fxConsent: 'Confirme na carteira para receber um aviso pelo WhatsApp.',
      review: 'Verificar com chave de acesso',
      verify: 'Verificar identidade',
      wallet: 'Abrir carteira',
      pickup: 'Ver referência de saque',
      ramp: 'Continuar com o provedor',
      receipt: 'Ver comprovante',
      expired: 'A autorização expirou. Solicite outra.',
      openFailed: 'Não foi possível abrir o link. Tente novamente.',
      checkReview: 'Confira o status atual no Pasillo.',
      partial: 'Algumas solicitações falharam',
      checkActions: 'Confira as ações disponíveis antes de tentar novamente.',
      updating: 'Atualizando…',
      stale: 'Falha ao atualizar. Exibindo o último resultado.',
      connect: 'Conecte sua conta',
      link: 'Autorize seu número do WhatsApp no Pasillo.',
      balance: 'Saldos',
      primary: 'Conta principal',
      secondary: 'Conta somente para consulta',
      savings: 'Poupança',
      unavailable: 'Indisponível',
    },
    ar: {
      moneyLocale: 'en-US',
      next: 'التالي',
      codeEnded: 'انتهت صلاحية رمز الدفع',
      tryAgain: 'حدّث للتحقق من الحالة.',
      unavailableResult: 'تعذر عرض النتيجة',
      failed: 'تحقق من الرد في المحادثة.',
      canceled: 'تم إلغاء الطلب',
      noAction: 'لا يلزم اتخاذ أي إجراء آخر.',
      noMatch: 'لم يعثر على سجل مطابق',
      reference: 'تحقق من المرجع والمحفظة المتصلة.',
      large: 'نتيجة كبيرة',
      openResult: 'افتح النتيجة الآمنة في هذه المحادثة.',
      result: 'النتيجة متاحة',
      viewResult: 'راجع النتيجة في هذه المحادثة.',
      back: 'رجوع',
      detail: 'التفاصيل',
      statusHeader: 'الحالة',
      refresh: 'تحديث',
      message: 'مراجعة رسالة واتساب',
      fxAlert: 'مراجعة تنبيه السعر',
      fxConsent: 'أكّد التنبيه من محفظتك لاستلام رسالة واتساب واحدة.',
      review: 'مراجعة بمفتاح المرور',
      verify: 'تحقّق من الهوية',
      wallet: 'فتح المحفظة',
      pickup: 'عرض رقم الاستلام',
      ramp: 'المتابعة مع المزوّد',
      receipt: 'عرض الإيصال',
      expired: 'انتهت صلاحية الموافقة. اطلب موافقة جديدة.',
      openFailed: 'تعذّر فتح الرابط. حاول مرة أخرى.',
      checkReview: 'تحقّق من الحالة الحالية في باسيو.',
      partial: 'تعذّر إكمال بعض الطلبات',
      checkActions: 'راجع الإجراءات المتاحة قبل المحاولة مرة أخرى.',
      updating: 'جارٍ التحديث…',
      stale: 'تعذر التحديث. هذه آخر نتيجة.',
      connect: 'اربط محفظتك',
      link: 'أكّد رقم واتساب في باسيو.',
      balance: 'الأرصدة',
      primary: 'الحساب الرئيسي',
      secondary: 'حساب للعرض فقط',
      savings: 'المدخرات',
      unavailable: 'غير متاح',
    },
  };
  let copy = translations.en;

  const protocolVersion = '2026-01-26';
  const initId = crypto.randomUUID();
  let origin: string | undefined;
  let supportsRead = false;
  let supportsSubscribe = false;
  let supportsLinks = false;
  let away = false;
  const resources = new Map<string, Resource>();
  let tool = '';
  let query: Record<string, unknown> = {};
  const privateActions = new Map<
    HTMLButtonElement,
    {
      href: string;
      expiresAt: number;
      approvalId?: string;
      openId?: string;
      receipt: boolean;
      pickup: boolean;
      ramp: boolean;
      verification: boolean;
      reports: boolean;
    }
  >();
  let lastHeight = 0;
  // Method syntax keeps bundler name helpers out of the serialized sandbox.
  const {
    send,
    localize,
    offerConnection,
    show,
    read,
    readAll,
    resume,
    watch,
    watchReview,
    expire,
    showCard,
    page,
    navigate,
    reset,
    progress,
    updateReview,
    update,
    tracker,
    insights,
    renderResult,
    showActions,
    retire,
    money,
    balances,
    notice,
    open,
    receive,
  } = {
    send(message: Record<string, unknown>) {
      window.parent.postMessage(
        { jsonrpc: '2.0', ...message },
        origin && origin !== 'null' ? origin : '*'
      );
    },
    localize(locale: unknown) {
      if (typeof locale !== 'string') return;
      const language = locale.toLowerCase().split('-')[0];
      if (language !== 'en' && language !== 'es' && language !== 'pt' && language !== 'ar') return;
      document.documentElement.lang = language;
      document.documentElement.dir = main.dir = language === 'ar' ? 'rtl' : 'ltr';
      copy = translations[language];
      back.textContent = copy.back;
      pageButton.textContent = copy.next;
      refresh.textContent = copy.refresh;
      review.textContent = copy.review;
    },
    offerConnection(unlinked: boolean) {
      connect.hidden = !(unlinked && supportsLinks && number && /^[1-9]\d{6,14}$/.test(number));
    },
    show(spec: UiSpec) {
      if (!spec || spec.version !== '1.0' || !Array.isArray(spec.blocks) || spec.blocks.length > 50)
        throw new Error();
      const safe = renderer.render(
        spec,
        { ...messages, web: { ...messages.web, uiStatusHeader: copy.statusHeader } },
        supportsRead ? { receipt: copy.receipt, charge: copy.detail, cash: copy.detail } : undefined
      );
      main.innerHTML = safe;
      offerConnection(
        spec.blocks[0]?.type === 'WalletInsightsCard' && !spec.blocks[0].walletLinked
      );
      initial.textContent = JSON.stringify(spec);
      if (spec.title) document.title = spec.title;
      status.textContent = '';
    },
    progress() {
      const active = Array.from(resources.values());
      const busy = active.some((item) => item.requestId);
      if (busy) main.setAttribute('aria-busy', 'true');
      else main.removeAttribute('aria-busy');
      refresh.hidden = !active.length;
      status.textContent = busy
        ? copy.updating
        : active.some((item) => item.failed)
          ? copy.stale
          : '';
    },
    read(resource: Resource, retry = false) {
      if (resource.requestId && !retry) {
        resource.queued = true;
        return;
      }
      resource.requestId = crypto.randomUUID();
      resource.queued = false;
      if (resource.approvalId) {
        for (const [button, action] of privateActions)
          if (action.approvalId === resource.approvalId) button.disabled = true;
      }
      progress();
      send({ method: 'resources/read', id: resource.requestId, params: { uri: resource.uri } });
    },
    readAll() {
      for (const resource of resources.values()) read(resource, true);
    },
    resume() {
      if (!away || document.visibilityState === 'hidden') return;
      away = false;
      readAll();
    },
    watch(uri: string, approvalId?: string) {
      if (!supportsRead || !uri || resources.has(uri)) return;
      const resource: Resource = { uri, approvalId };
      resources.set(uri, resource);
      refresh.hidden = false;
      if (supportsSubscribe && !/^ui:\/\/pasillo\/(quote-card|treasury-plan)\b/.test(uri)) {
        resource.subscriptionId = crypto.randomUUID();
        send({ method: 'resources/subscribe', id: resource.subscriptionId, params: { uri } });
      }
      if (approvalId) read(resource);
    },
    watchReview(approvalId: unknown) {
      if (typeof approvalId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(approvalId))
        watch('pasillo://review/status?approvalId=' + approvalId, approvalId);
    },
    page(uri = '', cursor?: unknown) {
      nextUri = '';
      if (
        supportsRead &&
        (uri.startsWith('pasillo://wallet/charges?') ||
          uri.startsWith('pasillo://approvals/list?')) &&
        uri.length <= 512
      )
        nextUri = uri;
      if (
        supportsRead &&
        uri.startsWith('ui://pasillo/transfer-tracker?') &&
        typeof cursor === 'string' &&
        /^[a-zA-Z0-9_-]{1,256}$/.test(cursor)
      ) {
        const next = new URL(uri);
        if (
          ['cash', 'activity'].includes(next.searchParams.get('view') ?? '') &&
          !next.searchParams.has('anchorSessionId')
        ) {
          next.searchParams.set('cursor', cursor);
          nextUri = next.href;
        }
      }
      pageButton.hidden = !nextUri;
    },
    expire() {
      notice(copy.codeEnded, copy.tryAgain);
    },
    showCard(card: Record<string, any>) {
      localize(card.locale);
      if (card.reportControls === false)
        for (const [button, action] of privateActions) if (action.reports) retire(button);
      if (card.awaitingVerification === false)
        for (const [button, action] of privateActions) if (action.verification) retire(button);
      if (expires !== undefined) clearTimeout(expires);
      expires = undefined;
      if (card.expiresAt !== undefined) {
        const remaining = Date.parse(card.expiresAt) - Date.now();
        if (!(remaining > 0 && remaining < 2147483647)) return expire();
        expires = setTimeout(expire, remaining);
      }
      if (
        !card.uri &&
        card.uiSpec?.blocks?.some(
          (b: UiSpec['blocks'][number]) =>
            b.type === 'StatusTable' && b.rows.some((row) => row.detail?.kind === 'charge')
        )
      )
        snapshot = card.uiSpec;
      show(card.uiSpec);
      offerConnection(card.unlinked === true);
      page(card.nextUri);
    },
    navigate(uri: string | UiSpec, previous?: string | UiSpec) {
      if (!supportsRead || !uri) return;
      if (previous) stack.push(previous);
      reset(true);
      if (typeof uri !== 'string') {
        snapshot = uri;
        return show(uri);
      }
      initial.textContent = '';
      main.replaceChildren();
      watch(uri);
      const active = resources.get(uri);
      if (active) read(active);
    },
    reset(preserveHistory = false) {
      if (expires !== undefined) clearTimeout(expires);
      expires = undefined;
      snapshot = undefined;
      page();
      if (!preserveHistory) stack.length = 0;
      back.hidden = !stack.length;
      for (const resource of resources.values()) {
        if (resource.subscriptionId)
          send({
            method: 'resources/unsubscribe',
            id: crypto.randomUUID(),
            params: { uri: resource.uri },
          });
      }
      resources.clear();
      progress();
      for (const button of privateActions.keys()) retire(button);
      review.hidden = true;
      connect.hidden = true;
    },
    updateReview(
      approvalId: string,
      data: { approvalId: string; status: ApprovalPreviewBlock['status'] }
    ) {
      if (data?.approvalId !== approvalId || typeof data.status !== 'string') throw new Error();
      const spec: UiSpec = JSON.parse(initial.textContent || '{}');
      const blocks = spec.blocks.slice();
      const index = blocks.findIndex(
        (block) => block.type === 'ApprovalPreview' && block.approvalId === approvalId
      );
      const current = blocks[index];
      if (current?.type === 'ApprovalPreview' && current.status !== data.status) {
        const updated = { ...current, status: data.status };
        blocks[index] = updated;
        const stagedPlan =
          current.actionType === 'wallet.execute_treasury_transfer' ||
          current.actionType === 'wallet.update_treasury_policy';
        show({ ...spec, blocks: stagedPlan && data.status !== 'pending' ? [updated] : blocks });
      }
      for (const [button, action] of privateActions) {
        if (action.approvalId !== approvalId) continue;
        if (data.status === 'pending' && action.expiresAt > Date.now()) {
          button.disabled = false;
          button.hidden = false;
        } else retire(button);
      }
    },
    update(resource: Resource, packet: Record<string, any>) {
      resource.requestId = undefined;
      if (resource.queued) return read(resource);
      const { uri, approvalId } = resource;
      try {
        const part = packet.result?.contents?.find((item: { uri: string }) => item.uri === uri);
        if (part?.mimeType === 'application/json') {
          const data = JSON.parse(part.text);
          if (approvalId) updateReview(approvalId, data);
          else if (uri === 'pasillo://wallet/balance') balances(data);
          else if (
            /^pasillo:\/\/(whatsapp\/wallet|approvals\/list|wallet\/(charges|sales|permissions|verification))\?/.test(
              uri
            )
          )
            showCard(data);
          else show(data.uiSpec);
        } else {
          if (approvalId || part?.mimeType !== 'text/html;profile=mcp-app') throw new Error();
          const fragment = part.text.split('id="pasillo-ui-spec">')[1];
          const spec: UiSpec = JSON.parse(fragment.slice(0, fragment.indexOf('<')));
          show(spec);
          page(uri, part._meta?.['pasillo.app/nextCursor']);
          const first = spec.blocks[0];
          if (uri.startsWith('ui://pasillo/transfer-tracker')) {
            const session = new URL(uri).searchParams.get('anchorSessionId');
            const active =
              session && first?.type === 'TransferTimeline' && first.transferId === session
                ? first.steps.find((step) => step.status === 'active')?.id
                : undefined;
            for (const [button, action] of privateActions)
              if (action.pickup || (action.ramp && active !== 'interactive_ready')) retire(button);
            const links = part._meta?.['pasillo.app/actions'];
            if (
              session &&
              active === 'pickup_ready' &&
              Array.isArray(links) &&
              links.length === 1 &&
              links[0]?.kind === 'cash_pickup'
            )
              showActions(links, undefined, session);
          }
          if (
            uri.startsWith('ui://pasillo/receipt') &&
            (first?.type !== 'ReceiptCard' || first.status !== 'paid')
          ) {
            for (const [button, action] of privateActions) if (action.receipt) retire(button);
          }
        }
        resource.failed = false;
      } catch {
        if (uri.startsWith('ui://pasillo/transfer-tracker'))
          for (const [button, action] of privateActions)
            if (action.pickup || action.ramp) retire(button);
        if (uri.startsWith('pasillo://wallet/verification?'))
          for (const [button, action] of privateActions) if (action.verification) retire(button);
        if (uri.startsWith('pasillo://wallet/sales?'))
          for (const [button, action] of privateActions) if (action.reports) retire(button);
        if (/^pasillo:\/\/wallet\/(charges|sales|permissions|verification)\?/.test(uri)) {
          if (expires !== undefined) clearTimeout(expires);
          notice(copy.unavailableResult, copy.tryAgain);
          page();
        }
        resource.failed = true;
      }
      progress();
    },
    tracker(lookup: Record<string, unknown>, fallback: string) {
      const params = new URLSearchParams();
      if (lookup.view === 'activity' || lookup.view === 'cash') {
        params.set('view', lookup.view);
        if (lookup.direction !== undefined) {
          if (
            lookup.view !== 'activity' ||
            (lookup.direction !== 'inflow' && lookup.direction !== 'outflow')
          )
            return '';
          params.set('direction', lookup.direction);
        }
        if (lookup.anchorSessionId !== undefined) {
          if (
            lookup.view !== 'cash' ||
            typeof lookup.anchorSessionId !== 'string' ||
            !/^[a-zA-Z0-9_:-]{1,128}$/.test(lookup.anchorSessionId) ||
            lookup.cursor !== undefined
          )
            return '';
          params.set('anchorSessionId', lookup.anchorSessionId);
        }
        if (lookup.cursor !== undefined) {
          if (typeof lookup.cursor !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(lookup.cursor))
            return '';
          params.set('cursor', lookup.cursor);
        }
        return 'ui://pasillo/transfer-tracker?' + params;
      }
      for (const key of ['transferId', 'approvalId', 'txHash', 'rail']) {
        const value = lookup[key];
        if (value === undefined) continue;
        if (typeof value !== 'string' || !/^[a-zA-Z0-9_:-]{1,128}$/.test(value)) return '';
        if (key === 'txHash' && !/^(?:0x)?[0-9a-f]{64}$/i.test(value)) return '';
        params.set(key === 'transferId' ? 'settlementId' : key, value);
      }
      if (!params.size) {
        if (typeof fallback !== 'string' || !/^[a-zA-Z0-9_:-]{1,128}$/.test(fallback)) return '';
        params.set('settlementId', fallback);
      }
      return 'ui://pasillo/transfer-tracker?' + params;
    },
    insights() {
      const params = new URLSearchParams();
      for (const k of ['locale', 'focus', 'tzOffsetMinutes']) {
        if (typeof query[k] === 'string' || typeof query[k] === 'number')
          params.set(k, String(query[k]));
      }
      if (query.strictUsd === true) params.set('strictUsd', 'true');
      return 'pasillo://wallet/insights' + (params.size ? '?' + params : '');
    },
    renderResult(result: Record<string, any>) {
      const actions = result['_meta']?.['pasillo.app/actions'];
      if (result.isError) {
        if (tool || !Array.isArray(actions) || !actions.length) throw new Error();
        notice(copy.partial, copy.checkActions);
        showActions(actions);
        return;
      }
      const envelope =
        result.structuredContent ??
        JSON.parse(
          result.content?.find((part: { type: string }) => part.type === 'text')?.text ?? 'null'
        );
      const snippet = result['_meta']?.['pasillo.app/result'];
      const verified =
        !tool &&
        typeof snippet?.tool === 'string' &&
        (envelope?.result !== undefined || envelope?.stashed === true);
      if (verified) {
        tool = snippet.tool;
        query = snippet.insights ?? {};
      }
      const output = verified && !envelope.stashed ? envelope.result : envelope;
      const card = tool && snippet?.tool === tool ? snippet.card : null;
      if (card) {
        if (
          typeof card.uri === 'string' &&
          card.uri.length <= 512 &&
          /^pasillo:\/\/(whatsapp\/wallet|approvals\/list|wallet\/(charges|sales|permissions|verification))\?/.test(
            card.uri
          )
        )
          watch(card.uri);
        showCard(card);
        showActions(actions, output);
        return;
      }
      localize(output?.locale ?? query.locale);
      const block = output?.uiSpec?.blocks?.[0];
      let next = '';
      if (tool === 'wallet.get_spending_and_savings' || block?.type === 'WalletInsightsCard')
        next = insights();
      if (tool === 'wallet.get_fiat_balance') next = 'pasillo://wallet/balance';
      if (block?.type === 'ReceiptCard')
        next = 'ui://pasillo/receipt?referenceCode=' + encodeURIComponent(block.referenceCode);
      if (
        block?.type === 'TransferTimeline' ||
        output?.lookup?.view === 'cash' ||
        output?.lookup?.view === 'activity'
      )
        next = tracker(output.lookup ?? query, block?.transferId);
      watch(next);
      page(next, output?.nextCursor);
      if (output?.uiSpec) show(output.uiSpec);
      else if (tool === 'wallet.get_fiat_balance') balances(output);
      else if (
        output?.userAction === 'fx_alert' &&
        output.alert?.status === 'confirmation_required'
      ) {
        const { fromCurrency, toCurrency, rateMicros, direction } = output.alert;
        if (
          !/^[A-Z]{3}$/.test(fromCurrency) ||
          !/^[A-Z]{3}$/.test(toCurrency) ||
          fromCurrency === toCurrency ||
          !Number.isSafeInteger(rateMicros) ||
          rateMicros <= 0 ||
          (direction !== 'above' && direction !== 'below')
        )
          throw new Error();
        const rate = new Intl.NumberFormat(copy.moneyLocale, {
          maximumFractionDigits: 6,
        }).format(rateMicros / 1_000_000);
        const comparison = direction === 'above' ? ' ≥ ' : ' ≤ ';
        notice(
          '\u20661 ' + fromCurrency + comparison + rate + ' ' + toCurrency + '\u2069',
          copy.fxConsent
        );
      } else if (output?.approval?.id) {
        const a = output.approval;
        show({
          version: '1.0',
          blocks: [
            {
              type: 'ApprovalPreview',
              approvalId: a.id,
              actionType: a.actionType,
              summary: a.summary,
              amountDisplay: money(a.amountCents, a.currency),
              status: a.status,
              sourceChannel: a.sourceChannel,
            },
          ],
        });
      } else if (output?.found === false) notice(copy.noMatch, copy.reference);
      else if (output?.stashed) notice(copy.large, copy.openResult);
      else notice(copy.result, copy.viewResult);
      showActions(actions, output);
      watchReview(
        output?.approval?.id ?? (block?.type === 'ApprovalPreview' ? block.approvalId : undefined)
      );
    },
    showActions(actions: unknown, output?: Record<string, any>, pickupSession?: string) {
      if (!supportsLinks || !Array.isArray(actions)) return;
      for (const item of actions) {
        if (typeof item?.url !== 'string' || !URL.canParse(item.url)) continue;
        const link = new URL(item.url);
        if (link.protocol !== 'https:' || link.username || link.password) continue;
        let expiresAt = Infinity;
        let label: string;
        if (item.kind === 'passkey' || item.kind === 'message') {
          const message = item.kind === 'message';
          if (message && tool && tool !== 'whatsapp.stage_outbound') continue;
          if (
            tool &&
            (!/^(wallet|whatsapp)\.(stage_|prepare_|cancel_or_refund_charge)/.test(tool) ||
              (!output?.stashed &&
                (output?.approval?.status !== 'pending' || item.approvalId !== output.approval.id)))
          )
            continue;
          if (
            typeof item.approvalId !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(item.approvalId) ||
            !item.intentId ||
            link.pathname !== (message ? '/message/' : '/approve/') + item.intentId
          )
            continue;
          expiresAt = Date.parse(item.expiresAt);
          if (!(expiresAt > Date.now())) continue;
          label = message ? copy.message : copy.review;
        } else if (item.kind === 'fx_alert') {
          if (tool && tool !== 'whatsapp.stage_fx_convert') continue;
          if (
            link.pathname !== '/wallet/' ||
            link.search !== '?view=alerts' ||
            !link.hash.startsWith('#alert?')
          )
            continue;
          if (tool) {
            const alert = output?.alert;
            const params = new URLSearchParams(link.hash.slice(7));
            if (
              output?.userAction !== 'fx_alert' ||
              alert?.status !== 'confirmation_required' ||
              params.size !== 4 ||
              params.get('fromCurrency') !== alert.fromCurrency ||
              params.get('toCurrency') !== alert.toCurrency ||
              params.get('direction') !== alert.direction ||
              params.get('rateMicros') !== String(alert.rateMicros)
            )
              continue;
          }
          label = copy.fxAlert;
        } else if (item.kind === 'wallet') {
          const reporting =
            (tool === 'wallet.manage_merchant_automation' ||
              tool === 'wallet.merchant_sales_report') &&
            output?.action === 'report_status' &&
            output.section === 'reports';
          const webhooks =
            tool === 'wallet.manage_merchant_automation' &&
            output?.action === 'open_settings' &&
            output.section === 'webhooks';
          if (
            link.pathname !== '/wallet/' ||
            link.hash ||
            !/^\?view=[a-z]+$/.test(link.search) ||
            (tool &&
              ((tool !== 'whatsapp.get_wallet' && !webhooks && !reporting) ||
                output?.userAction !== 'wallet' ||
                link.search !== '?view=' + output.section))
          )
            continue;
          label = copy.wallet;
        } else if (item.kind === 'cash_pickup') {
          if (
            !pickupSession &&
            tool &&
            ((tool !== 'wallet.start_moneygram_ramp' &&
              !(tool === 'wallet.get_transfer_status' && output?.pickupAvailable === true)) ||
              output?.userAction !== 'cash_pickup' ||
              output.status !== 'pending_user_transfer_complete')
          )
            continue;
          const params = new URLSearchParams(link.hash.slice(8));
          const id = params.get('id');
          if (
            link.pathname !== '/wallet/' ||
            link.search !== '?view=cash' ||
            !link.hash.startsWith('#pickup?') ||
            params.size !== 1 ||
            !id ||
            !/^[a-zA-Z0-9_:-]{1,128}$/.test(id) ||
            (pickupSession ? pickupSession !== id : tool && output?.lookup?.anchorSessionId !== id)
          )
            continue;
          label = copy.pickup;
        } else if (item.kind === 'verification') {
          if (tool && tool !== 'wallet.start_kyc') continue;
          if (output?.status && output.status !== 'in_progress' && output.status !== 'not_started')
            continue;
          label = copy.verify;
        } else if (item.kind === 'ramp') {
          if (output?.lookup?.anchorSessionId) {
            expiresAt = Date.parse(output.anchorSession?.expiresAt);
            if (
              output.status !== 'interactive_ready' ||
              output.lookup.anchorSessionId !== output.anchorSession?.id ||
              !(expiresAt > Date.now())
            )
              continue;
          }
          label = copy.ramp;
        } else if (item.kind === 'receipt') label = copy.receipt;
        else continue;
        const button = privateActions.size === 0 ? review : document.createElement('button');
        button.type = 'button';
        button.hidden = false;
        button.disabled = false;
        button.textContent = label;
        if (button !== review) review.parentElement?.append(button);
        const approvalId =
          item.kind === 'passkey' || item.kind === 'message' ? item.approvalId : undefined;
        privateActions.set(button, {
          href: link.href,
          expiresAt,
          approvalId,
          receipt: item.kind === 'receipt',
          pickup: item.kind === 'cash_pickup',
          ramp: item.kind === 'ramp',
          verification: item.kind === 'verification',
          reports: item.kind === 'wallet' && link.search === '?view=reports',
        });
        watchReview(approvalId);
      }
    },
    retire(button: HTMLButtonElement) {
      button.hidden = true;
      privateActions.delete(button);
      if (button !== review) button.remove();
    },
    money(cents: number, currency: string) {
      if (!Number.isSafeInteger(cents) || cents < 0 || !/^[A-Z]{3}$/.test(currency))
        throw new Error();
      // The form of formatMoneyWithCode, which a page made of plain text cannot import.
      const english = new Intl.NumberFormat('en-US', { style: 'currency', currency });
      const digits = cents % 100 ? 2 : english.resolvedOptions().maximumFractionDigits;
      const sign = english.format(0).replace(/\d.*$/, '');
      const amount = (Math.abs(cents) / 100).toLocaleString(copy.moneyLocale, {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
      return (
        (cents < 0 ? '-' : '') + (sign.startsWith(currency) ? '' : sign) + amount + ' ' + currency
      );
    },
    balances(data: Record<string, any>) {
      if (data.walletLinked === false) {
        notice(copy.connect, copy.link);
        offerConnection(true);
        return;
      }
      if (!Array.isArray(data.currencies)) throw new Error();
      const rows =
        Array.isArray(data.accounts) && data.accounts.length ? data.accounts : data.currencies;
      const names: Record<string, string> = { primary: copy.primary, secondary: copy.secondary };
      const items = rows.map(({ account, currency, availableCents }) => ({
        label: names[account] ? names[account] + ' · ' + currency : currency,
        value: money(availableCents, currency),
      }));
      for (const account of data.unavailableAccounts ?? [])
        items.push({ label: names[account]!, value: copy.unavailable });
      if (!items.length) throw new Error();
      if (data.savingsBalanceCents === null || data.savingsBalanceCents > 0) {
        items.push({
          label: copy.savings,
          value:
            data.savingsBalanceCents === null
              ? copy.unavailable
              : money(data.savingsBalanceCents, 'USD'),
        });
      }
      show({ version: '1.0', title: copy.balance, blocks: [{ type: 'MetricGrid', items }] });
    },
    notice(title: string, body: string) {
      show({ version: '1.0', blocks: [{ type: 'AlertBanner', title, body, tone: 'info' }] });
    },
    open(url: string) {
      const id = crypto.randomUUID();
      send({ id, method: 'ui/open-link', params: { url } });
      return id;
    },
    receive(event: MessageEvent) {
      const packet = event.data;
      if (event.source !== window.parent || packet?.jsonrpc !== '2.0') return;
      if (origin === undefined) {
        if (packet.id !== initId || packet.result?.protocolVersion !== protocolVersion) return;
        origin = event.origin;
        const capabilities = packet.result.hostCapabilities?.serverResources;
        supportsRead = Boolean(capabilities && typeof capabilities === 'object');
        supportsSubscribe = supportsRead && capabilities.subscribe === true;
        supportsLinks = Boolean(packet.result.hostCapabilities?.openLinks);
        localize(packet.result.hostContext?.locale ?? document.documentElement.lang);
        offerConnection(Boolean(main.querySelector('[data-wallet-linked="false"]')));
        send({ method: 'ui/notifications/initialized', params: {} });
        watch(initialUri);
        if (supportsRead && initialUri && initial.textContent) {
          try {
            const spec = JSON.parse(initial.textContent);
            if (spec.blocks?.some((b: UiSpec['blocks'][number]) => b.type === 'StatusTable'))
              show(spec);
          } catch {
            status.textContent = copy.stale;
          }
        }
        document.addEventListener(
          'visibilitychange',
          () => {
            if (document.visibilityState === 'hidden') away = true;
            else resume();
          },
          options
        );
        window.addEventListener(
          'blur',
          () => {
            away = true;
          },
          options
        );
        window.addEventListener('focus', resume, options);
        window.addEventListener(
          'pageshow',
          (page) => {
            if (page.persisted) readAll();
          },
          options
        );
        resize.observe(document.body);
        return;
      }
      if (event.origin !== origin) return;
      if (packet.method === 'ui/resource-teardown') {
        resize.disconnect();
        listeners.abort();
        reset();
        initial.textContent = '';
        main.replaceChildren();
        send({ id: packet.id, result: {} });
        return;
      }
      if (packet.method === 'ui/notifications/tool-input') {
        const args = packet.params?.arguments ?? {};
        reset();
        tool = typeof args.tool === 'string' && !args.code ? args.tool : '';
        try {
          query = JSON.parse(args.argsJson ?? '{}') ?? {};
        } catch {
          query = {};
        }
        localize(query.locale);
        status.textContent = copy.updating;
      } else if (packet.method === 'ui/notifications/tool-result') {
        reset();
        try {
          renderResult(packet.params);
        } catch {
          reset();
          notice(copy.unavailableResult, copy.failed);
        }
      } else if (packet.method === 'ui/notifications/tool-cancelled') {
        reset();
        notice(copy.canceled, copy.noAction);
      } else if (
        packet.method === 'notifications/resources/updated' ||
        packet.method === 'ui/notifications/resource-updated'
      ) {
        const resource = resources.get(packet.params?.uri);
        if (resource) read(resource);
      } else if (typeof packet.id === 'string') {
        for (const resource of resources.values()) {
          if (packet.id === resource.requestId) return update(resource, packet);
          if (packet.id === resource.subscriptionId) {
            if (packet.error) resource.subscriptionId = undefined;
            else read(resource);
            return;
          }
        }
        for (const [button, action] of privateActions) {
          if (action.openId !== packet.id) continue;
          action.openId = undefined;
          if (packet.error || packet.result?.isError) {
            const expired = action.expiresAt <= Date.now();
            if (!expired) button.hidden = false;
            status.textContent = expired ? copy.expired : copy.openFailed;
          }
          return;
        }
      }
    },
  };
  const resize = new ResizeObserver(() => {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    if (!height || height === lastHeight) return;
    lastHeight = height;
    send({ method: 'ui/notifications/size-changed', params: { height } });
  });

  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  connect.addEventListener(
    'click',
    () => {
      if (!connect.hidden && number) open('https://wa.me/' + number);
    },
    options
  );
  pageButton.addEventListener(
    'click',
    () => {
      const current = resources.keys().next().value;
      if (!pageButton.hidden && nextUri && current) navigate(nextUri, current);
    },
    options
  );
  back.addEventListener(
    'click',
    () => {
      if (!back.hidden && stack.length) navigate(stack.pop()!);
    },
    options
  );
  refresh.addEventListener('click', readAll, options);
  review.parentElement?.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      const action = privateActions.get(event.target);
      if (!action || event.target.disabled || event.target.hidden) return;
      if (action.expiresAt > Date.now()) {
        status.textContent = '';
        if (action.approvalId) {
          event.target.hidden = true;
          away = true;
          if (!supportsRead) status.textContent = copy.checkReview;
        }
        action.openId = open(action.href);
      } else {
        event.target.disabled = true;
        status.textContent = copy.expired;
      }
    },
    options
  );
  main.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof HTMLButtonElement) {
        const match = /^(receipt|cash|charge):([a-zA-Z0-9_:-]{1,128})$/.exec(
          event.target.dataset.detail ?? ''
        );
        if (!match || !supportsRead) return;
        const [, kind, id] = match;
        const current =
          [...resources.keys()].find(
            (uri) =>
              uri.startsWith('ui://pasillo/transfer-tracker?') ||
              uri.startsWith('pasillo://wallet/charges?')
          ) ?? snapshot;
        if (!id || !current) return;
        const encoded = encodeURIComponent(id);
        navigate(
          kind === 'receipt'
            ? 'ui://pasillo/receipt?referenceCode=' + encoded
            : kind === 'charge'
              ? 'pasillo://wallet/charges?chargeId=' +
                encoded +
                '&locale=' +
                document.documentElement.lang
              : 'ui://pasillo/transfer-tracker?view=cash&anchorSessionId=' + encoded,
          current
        );
        return;
      }
      const link = event.target instanceof Element && event.target.closest('a');
      if (!link || !supportsLinks) return;
      event.preventDefault();
      if (link.protocol === 'https:') open(link.href);
    },
    options
  );

  window.addEventListener('message', receive, options);
  send({
    id: initId,
    method: 'ui/initialize',
    params: {
      protocolVersion,
      appInfo: { name: 'Pasillo', version: '1.0.0' },
      appCapabilities: { availableDisplayModes: ['inline'] },
    },
  });
}
