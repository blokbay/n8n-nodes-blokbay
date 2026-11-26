import { createHmac, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import {
	blokbayRequest,
	getApiBase,
	INVOICE_ID_RE,
	PAYMENT_ID_RE,
} from '../Blokbay/GenericFunctions';

/** Seconds of clock difference accepted between Blokbay and n8n. */
const TOLERANCE_SECONDS = 300;
/** Event IDs remembered to ignore repeated deliveries of the same event. */
const SEEN_MAX = 500;

export const EVENT_TYPES = [
	{ name: 'Invoice Paid', value: 'invoice.paid' },
	{ name: 'Invoice Voided', value: 'invoice.voided' },
	{ name: 'Invoice Overdue', value: 'invoice.overdue' },
	{ name: 'Payment Paid', value: 'payment.paid' },
	{ name: 'Payment Expired', value: 'payment.expired' },
];

/** Checks a Blokbay-Signature header ("t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">) in constant time. */
export function verifySignature(
	raw: Buffer,
	header: string,
	secret: string,
	nowSeconds: number,
): 'ok' | 'missing' | 'expired' | 'mismatch' {
	if (!header || !secret) return 'missing';
	let t = '';
	const signatures: string[] = [];
	for (const part of header.split(',')) {
		const [k, ...rest] = part.trim().split('=');
		const v = rest.join('=');
		if (k === 't') t = v;
		else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) signatures.push(v.toLowerCase());
	}
	if (!/^\d{1,12}$/.test(t) || !signatures.length) return 'missing';
	if (Math.abs(nowSeconds - Number(t)) > TOLERANCE_SECONDS) return 'expired';
	const expected = createHmac('sha256', secret)
		.update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), raw]))
		.digest();
	const ok = signatures.some((s) => {
		const given = Buffer.from(s, 'hex');
		return given.length === expected.length && timingSafeEqual(given, expected);
	});
	return ok ? 'ok' : 'mismatch';
}

export class BlokbayTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Blokbay Trigger',
		name: 'blokbayTrigger',
		icon: { light: 'file:../../icons/blokbay.svg', dark: 'file:../../icons/blokbay.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when Blokbay sends a signed webhook, such as invoice.paid',
		defaults: {
			name: 'Blokbay Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'blokbayApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'Copy the Production URL of this node into Webhook URL in your Blokbay settings (API section), then put the signing secret (whsec_...) in the Blokbay API credential. The URL must be public HTTPS.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: EVENT_TYPES,
				default: ['invoice.paid'],
				description: 'Events that start the workflow. Other events are acknowledged and ignored.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Ignore Repeated Events',
						name: 'dedupe',
						type: 'boolean',
						default: true,
						description:
							'Whether to ignore an event already received (Blokbay may deliver the same event more than once). Works on the production URL.',
					},
					{
						displayName: 'Read Again From the API',
						name: 'refetch',
						type: 'boolean',
						default: true,
						description:
							'Whether to read the invoice or payment again from the Blokbay API and output that copy instead of the webhook body',
					},
					{
						displayName: 'Verify Signature',
						name: 'verifySignature',
						type: 'boolean',
						default: true,
						description:
							'Whether to refuse requests without a valid Blokbay-Signature made with the signing secret of the credential',
					},
				],
			},
		],
	};

	webhookMethods = {
		default: {
			// The webhook URL is set by hand in the Blokbay settings: there is nothing to register remotely.
			async checkExists(this: IHookFunctions): Promise<boolean> {
				return true;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as {
			rawBody?: Buffer;
			readRawBody?: () => Promise<void>;
			body?: unknown;
			headers: Record<string, string | string[] | undefined>;
		};
		const res = this.getResponseObject();
		const reply = (status: number, message: string): IWebhookResponseData => {
			res.status(status).json({ received: status < 300, message });
			return { noWebhookResponse: true };
		};

		const options = this.getNodeParameter('options', {}) as IDataObject;
		const events = this.getNodeParameter('events', []) as string[];
		const credentials = await this.getCredentials('blokbayApi');

		if (!req.rawBody && typeof req.readRawBody === 'function') await req.readRawBody();
		const raw = req.rawBody;
		if (!raw || !raw.length) return reply(400, 'empty body');

		if (options.verifySignature !== false) {
			const secret = String(credentials.webhookSecret || '').trim();
			if (!secret) return reply(401, 'webhook signing secret missing in the Blokbay API credential');
			const header = req.headers['blokbay-signature'];
			const check = verifySignature(
				raw,
				Array.isArray(header) ? header[0] : String(header || ''),
				secret,
				Math.floor(Date.now() / 1000),
			);
			if (check !== 'ok') return reply(401, `invalid signature (${check})`);
		}

		let event: IDataObject;
		try {
			event = JSON.parse(raw.toString('utf8')) as IDataObject;
		} catch {
			return reply(400, 'invalid JSON');
		}
		if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
			return reply(400, 'invalid event');
		}
		const type = event.type;
		if (type === 'ping') return reply(200, 'pong');
		if (!events.includes(type)) return reply(200, `ignored ${type}`);

		const data = (event.data || {}) as IDataObject;
		const id = String(data.id || '');
		const isInvoice = type.startsWith('invoice.');
		if (isInvoice ? !INVOICE_ID_RE.test(id) : !PAYMENT_ID_RE.test(id)) {
			return reply(200, 'unknown object');
		}

		let object = data;
		let refetched = false;
		if (options.refetch !== false) {
			try {
				const fresh = await blokbayRequest(
					this,
					'GET',
					isInvoice ? `/api/v1/invoices/${id}` : `/api/v1/payments/${id}`,
				);
				if (fresh.statusCode === 404) return reply(200, 'unknown object');
				if (fresh.statusCode < 200 || fresh.statusCode >= 300 || fresh.body.id !== id) {
					return reply(503, 'could not read the object from the API, retry later');
				}
				object = fresh.body;
				refetched = true;
			} catch {
				// API unreachable: answer 503 so Blokbay delivers the event again later.
				return reply(503, 'could not read the object from the API, retry later');
			}
			if (isInvoice) {
				const base = await getApiBase(this);
				const url = String(object.url || '');
				if (!url.startsWith(`${base}/i/`) || !/^[0-9a-f]{64}$/.test(url.slice(base.length + 3))) {
					return reply(200, 'unexpected invoice');
				}
			}
		}

		// Repeated delivery of the same event, or same state already seen: acknowledge without running twice.
		const eventId = String(event.id || '');
		const dedupeKey = `${eventId}|${id}|${String(object.status || '')}`;
		if (options.dedupe !== false && eventId) {
			const staticData = this.getWorkflowStaticData('node');
			const seen = Array.isArray(staticData.seenEvents) ? (staticData.seenEvents as string[]) : [];
			if (seen.includes(dedupeKey)) return reply(200, 'duplicate');
			seen.push(dedupeKey);
			staticData.seenEvents = seen.slice(-SEEN_MAX);
		}

		res.status(200).json({ received: true, message: 'ok' });
		const json: IDataObject = {
			event_id: eventId,
			event_type: type,
			event_created: event.created ?? null,
			account: event.account ?? null,
			verified: options.verifySignature !== false,
			refetched,
		};
		json[isInvoice ? 'invoice' : 'payment'] = object;
		return {
			noWebhookResponse: true,
			workflowData: [[{ json }]],
		};
	}
}
