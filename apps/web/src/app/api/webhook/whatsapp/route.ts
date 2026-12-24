import { handleWhatsAppWebhookRequest } from '@stellar-whatsapp/whatsapp';
import { getRuntimeContext, resolveRequestOrigin } from '@/lib/runtime';

async function handleWhatsAppWebhook(request: Request): Promise<Response> {
  const { store } = await getRuntimeContext();
  return handleWhatsAppWebhookRequest(request, {
    store,
    appBaseUrl: resolveRequestOrigin(request),
    adapterConfig: {
      whatsappAppSecret: process.env.WHATSAPP_APP_SECRET,
      whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
      whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN,
      whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  return handleWhatsAppWebhook(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleWhatsAppWebhook(request);
}
