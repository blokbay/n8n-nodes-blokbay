import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	IWebhookFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

export const INVOICE_ID_RE = /^inv_[a-z0-9]{6,40}$/;
export const PAYMENT_ID_RE = /^gp_[a-z0-9]{6,40}$/;

export const CURRENCY_DECIMALS: Record<string, number> = {
	USD: 2,
	EUR: 2,
	GBP: 2,
	CHF: 2,
	JPY: 0,
	CAD: 2,
	AUD: 2,
	SGD: 2,
	HKD: 2,
	AED: 2,
};

export const LANGUAGES = [
	'en',
	'it',
	'fr',
	'de',
	'es',
	'pt',
	'ru',
	'zh',
	'ja',
	'hi',
	'ko',
	'tr',
	'id',
	'ar',
	'vi',
	'pl',
];

type BlokbayContext = IExecuteFunctions | IWebhookFunctions;

export interface BlokbayResponse {
	statusCode: number;
	body: IDataObject;
}

/** Base URL of the API from the credential, without the trailing slash. */
export async function getApiBase(ctx: BlokbayContext): Promise<string> {
	const credentials = await ctx.getCredentials('blokbayApi');
	const base = String(credentials.apiUrl || 'https://blokbay.com')
		.trim()
		.replace(/\/+$/, '');
	return base || 'https://blokbay.com';
}

/**
 * Calls the Blokbay API with the secret key of the credential. The answer is returned with its status
 * code (HTTP errors are not thrown here) so the caller can react to specific error codes, such as 409 number.
 */
export async function blokbayRequest(
	ctx: BlokbayContext,
	method: IHttpRequestMethods,
	path: string,
	options: { body?: IDataObject; qs?: IDataObject; idempotencyKey?: string } = {},
): Promise<BlokbayResponse> {
	const base = await getApiBase(ctx);
	const request: IHttpRequestOptions = {
		method,
		url: `${base}${path}`,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		headers: { Accept: 'application/json' },
	};
	if (options.body) request.body = options.body;
	if (options.qs) request.qs = options.qs;
	if (options.idempotencyKey) {
		request.headers = { ...request.headers, 'Idempotency-Key': options.idempotencyKey.slice(0, 100) };
	}
	const response = (await ctx.helpers.httpRequestWithAuthentication.call(
		ctx,
		'blokbayApi',
		request,
	)) as { statusCode: number; body: unknown };
	let body = response.body as IDataObject;
	if (typeof response.body === 'string') {
		try {
			body = JSON.parse(response.body) as IDataObject;
		} catch {
			body = { error: 'bad_response', message: response.body.slice(0, 300) };
		}
	}
	return { statusCode: response.statusCode, body: body && typeof body === 'object' ? body : {} };
}

/** Throws a NodeApiError for any non 2xx answer, with the Blokbay error code and message. */
export function assertOk(
	ctx: BlokbayContext,
	response: BlokbayResponse,
	itemIndex?: number,
): IDataObject {
	if (response.statusCode >= 200 && response.statusCode < 300) return response.body;
	const code = String(response.body.error || 'error');
	const message = String(response.body.message || `HTTP ${response.statusCode}`);
	throw new NodeApiError(ctx.getNode(), response.body as JsonObject, {
		message: `Blokbay API error (${code}): ${message}`,
		httpCode: String(response.statusCode),
		itemIndex,
	});
}

/** Checks the shape of an invoice returned by the API: id and payment link on the configured base URL. */
export function assertInvoice(
	ctx: BlokbayContext,
	invoice: IDataObject,
	base: string,
	itemIndex?: number,
): IDataObject {
	const id = String(invoice.id || '');
	const url = String(invoice.url || '');
	const prefix = `${base}/i/`;
	if (
		!INVOICE_ID_RE.test(id) ||
		!url.startsWith(prefix) ||
		!/^[0-9a-f]{64}$/.test(url.slice(prefix.length))
	) {
		throw new NodeOperationError(ctx.getNode(), 'Unexpected invoice returned by the Blokbay API', {
			description: `Invoice id "${id}" or link "${url}" does not match the configured API URL ${base}.`,
			itemIndex,
		});
	}
	return invoice;
}

const LINK_RE = /\bhttps?:\/\/\S*|\bwww\.\S*|<[^>]*>/gi;
const DOMAIN_RE =
	/(^|[^\p{L}\p{N}@-])[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})*\.(com|net|org|io|co|info|biz|xyz|app|dev|me|ru|cn|top|site|online|shop|store|link|click|live|pro|cc|ly|to|gg|it|de|fr|uk|es|eu|us|ch|nl|be|at|pl|tr|br|in|jp|kr|vn|id|ae|sa|ws|su)(?![\p{L}\p{N}])/giu;

/** Removes web addresses, bare domain names and HTML tags: the API refuses them in texts (error 400 links). */
export function stripLinks(value: unknown): string {
	return String(value ?? '')
		.replace(LINK_RE, ' ')
		.replace(DOMAIN_RE, '$1')
		.replace(/[ \t]{2,}/g, ' ')
		.trim();
}

/** Invoice number: letters, digits and / . _ - only, at most 40 characters. */
export function cleanNumber(value: unknown): string {
	return String(value ?? '')
		.replace(/[^\p{L}\p{N}/._-]/gu, '')
		.slice(0, 40);
}

/** Amount as a string with the decimals of the currency (JPY without decimals). */
export function formatAmount(value: unknown, currency: string): string | null {
	const decimals = CURRENCY_DECIMALS[currency] ?? 2;
	const raw = String(value ?? '')
		.trim()
		.replace(/,/g, '.');
	if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
	const n = Number(raw);
	if (!Number.isFinite(n) || n < 0) return null;
	const [whole, frac = ''] = raw.split('.');
	if (frac.length <= decimals) return decimals ? `${whole}.${frac.padEnd(decimals, '0')}` : whole;
	return n.toFixed(decimals);
}

/** Quantity with at most 3 decimals. */
export function formatQuantity(value: unknown): number | null {
	const n = Number(String(value ?? '1').replace(/,/g, '.'));
	if (!Number.isFinite(n) || n <= 0) return null;
	return Math.round(n * 1000) / 1000;
}

/** YYYY-MM-DD from a date or date-time value, empty when not set. */
export function toYmd(value: unknown): string {
	const s = String(value ?? '').trim();
	if (!s) return '';
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	const d = new Date(s);
	return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}
