import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import { useEffect, useState } from 'react';
import type { DeskSnapshot } from '@/lib/desk-snapshot';

export const mcpCredentialCopy = {
  en: {
    token: 'Signed MCP Bearer Token',
    mint: 'Mint token',
    generating: 'Minting…',
    embedded: 'Included in configuration',
    stale: 'Permissions changed',
    header: 'Copy Header',
    config: 'Copy config',
    choose: 'Choose how long the token should work. You can revoke it here at any time.',
    save: 'Copy the configuration before reloading. Keep downloaded files private.',
    changed: 'The selected permissions changed. Mint another token to use these permissions.',
    clear: 'Clear from tab',
    another: 'Mint another token',
    setup: 'Open setup',
    instructions:
      'Setup links include only the server URL. Copy the configuration or add the Authorization header in a client that supports it.',
    title: 'Your MCP tokens',
    note: 'Signing out keeps these tokens active until they expire. Revoke a token to disconnect every client using it.',
    read: 'Read only',
    stage: 'Read and stage',
    expires: 'Expires',
    revoke: 'Revoke',
    confirm: 'Revoke now',
    keep: 'Cancel',
    busy: 'Revoking…',
    failed: 'Could not confirm revocation. Try again.',
  },
  es: {
    token: 'Token de acceso MCP',
    mint: 'Crear token',
    generating: 'Creando…',
    embedded: 'Incluido en la configuración',
    stale: 'Permisos modificados',
    header: 'Copiar cabecera',
    config: 'Copiar configuración',
    choose: 'Elige cuánto tiempo durará el token. Puedes revocarlo aquí en cualquier momento.',
    save: 'Copia la configuración antes de recargar. Mantén los archivos descargados en privado.',
    changed: 'Cambiaste los permisos. Crea otro token para usar los permisos nuevos.',
    clear: 'Quitar de la pestaña',
    another: 'Crear otro token',
    setup: 'Abrir configuración',
    instructions:
      'Los enlaces solo incluyen la URL del servidor. Copia la configuración o agrega la cabecera Authorization en un cliente compatible.',
    title: 'Tus tokens MCP',
    note: 'Al cerrar sesión, los tokens siguen activos hasta que caduquen. Revoca un token para desconectar a todos los clientes que lo usan.',
    read: 'Solo lectura',
    stage: 'Lectura y preparación',
    expires: 'Caduca',
    revoke: 'Revocar',
    confirm: 'Revocar ahora',
    keep: 'Cancelar',
    busy: 'Revocando…',
    failed: 'No se pudo confirmar la revocación. Inténtalo de nuevo.',
  },
  pt: {
    token: 'Token de acesso MCP',
    mint: 'Criar token',
    generating: 'Criando…',
    embedded: 'Incluído na configuração',
    stale: 'Permissões alteradas',
    header: 'Copiar cabeçalho',
    config: 'Copiar configuração',
    choose: 'Escolha a duração do token. Você pode revogá-lo aqui a qualquer momento.',
    save: 'Copie a configuração antes de recarregar. Mantenha os arquivos baixados em sigilo.',
    changed: 'As permissões mudaram. Crie outro token para usar as novas permissões.',
    clear: 'Remover desta aba',
    another: 'Criar outro token',
    setup: 'Abrir configuração',
    instructions:
      'Os links incluem apenas a URL do servidor. Copie a configuração ou adicione o cabeçalho Authorization em um cliente compatível.',
    title: 'Seus tokens MCP',
    note: 'Ao sair, os tokens continuam ativos até expirarem. Revogue um token para desconectar todos os clientes que o utilizam.',
    read: 'Somente leitura',
    stage: 'Leitura e preparação',
    expires: 'Expira',
    revoke: 'Revogar',
    confirm: 'Revogar agora',
    keep: 'Cancelar',
    busy: 'Revogando…',
    failed: 'Não foi possível confirmar a revogação. Tente novamente.',
  },
  ar: {
    token: 'رمز وصول MCP',
    mint: 'إنشاء رمز',
    generating: 'جارٍ الإنشاء…',
    embedded: 'مضمّن في الإعدادات',
    stale: 'تغيّرت الأذونات',
    header: 'نسخ الترويسة',
    config: 'نسخ الإعدادات',
    choose: 'اختر مدة صلاحية الرمز. يمكنك إلغاؤه هنا في أي وقت.',
    save: 'انسخ الإعدادات قبل إعادة تحميل الصفحة. احتفظ بالملفات التي نزّلتها في مكان آمن.',
    changed: 'تغيّرت الأذونات. أنشئ رمزًا آخر لاستخدام الأذونات الجديدة.',
    clear: 'إزالة من علامة التبويب',
    another: 'إنشاء رمز آخر',
    setup: 'فتح الإعدادات',
    instructions:
      'تحتوي روابط الإعداد على عنوان الخادم فقط. انسخ الإعدادات أو أضف ترويسة Authorization في تطبيق يدعمها.',
    title: 'رموز وصول MCP',
    note: 'تظل الرموز نشطة بعد تسجيل الخروج حتى انتهاء صلاحيتها. إلغاء الرمز يفصل كل التطبيقات التي تستخدمه.',
    read: 'قراءة فقط',
    stage: 'قراءة وإعداد الطلبات',
    expires: 'تنتهي الصلاحية',
    revoke: 'إلغاء الرمز',
    confirm: 'إلغاء الرمز الآن',
    keep: 'تراجع',
    busy: 'جارٍ الإلغاء…',
    failed: 'تعذر تأكيد إلغاء الرمز. أعد المحاولة.',
  },
};

interface CredentialListProps {
  readonly tokens: DeskSnapshot['mcpTokens'];
  readonly locale: SupportedLanguageCode;
  readonly onRevoke: (id: string) => Promise<boolean>;
}

type Action = { kind: 'confirm' | 'pending' | 'failed'; id: string };

export function McpCredentials({ tokens, locale, onRevoke }: CredentialListProps) {
  const copy = mcpCredentialCopy[locale];
  const [action, setAction] = useState<Action | null>(null);
  const [asOf, setAsOf] = useState(Date.now);
  const active = tokens.filter((token) => Date.parse(token.expiresAt) > asOf);
  const nextExpiry = Math.min(...active.map((token) => Date.parse(token.expiresAt)));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timeout = window.setTimeout(
      () => setAsOf(Date.now()),
      Math.max(0, nextExpiry - Date.now())
    );
    return () => window.clearTimeout(timeout);
  }, [nextExpiry]);
  if (!active.length) return null;
  const revoke = async (id: string) => {
    setAction({ kind: 'pending', id });
    const ok = await onRevoke(id);
    setAction(ok ? null : { kind: 'failed', id });
  };
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section className="flex flex-col gap-2 border-t border-[#E6E4DF] pt-3">
      <div>
        <h2 className="text-xs font-semibold text-[#141413]">
          {copy.title} ({active.length})
        </h2>
        <p className="text-[11px] text-[#57554F]">{copy.note}</p>
      </div>
      <ul className="divide-y divide-[#E6E4DF] rounded-md bg-white border border-[#DFDDD7]">
        {active.map(({ id, readOnly, scope, toolsets, expiresAt }) => {
          const state = action?.id === id ? action.kind : null;
          return (
            <li key={id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="flex flex-col gap-1 min-w-0 text-[11px] text-[#57554F]">
                <div className="flex items-center flex-wrap gap-2">
                  <span className="font-code font-semibold text-[#141413]" dir="ltr">
                    …{id.slice(-8)}
                  </span>
                  <span className="bg-[#F2F1ED] rounded-full px-2 py-0.5">
                    {readOnly ? copy.read : copy.stage}
                  </span>
                  <span>
                    {copy.expires}{' '}
                    <time dateTime={expiresAt}>{time.format(new Date(expiresAt))}</time>
                  </span>
                </div>
                <span dir="ltr" className="font-code break-words">
                  {scope} · {toolsets.join(', ')}
                </span>
                {state === 'failed' ? (
                  <span role="alert" className="text-[#872422]">
                    {copy.failed}
                  </span>
                ) : null}
              </div>
              <div className="flex gap-2 items-center">
                {state === 'confirm' ? (
                  <button
                    type="button"
                    className="px-2 py-2 text-xs cursor-pointer"
                    onClick={() => setAction(null)}
                  >
                    {copy.keep}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={action?.kind === 'pending'}
                  onClick={() =>
                    state === 'confirm' ? void revoke(id) : setAction({ kind: 'confirm', id })
                  }
                  className={`rounded-md px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-60 ${state === 'confirm' ? 'bg-[#872422] text-white' : 'text-[#872422] border border-[#E9B9BC] hover:bg-[#FDEBEC]'}`}
                >
                  {state === 'pending'
                    ? copy.busy
                    : state === 'confirm'
                      ? copy.confirm
                      : copy.revoke}
                  <span className="sr-only"> {id.slice(-8)}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
