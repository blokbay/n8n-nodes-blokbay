import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	assertInvoice,
	assertOk,
	blokbayRequest,
	cleanNumber,
	CURRENCY_DECIMALS,
	formatAmount,
	formatQuantity,
	getApiBase,
	INVOICE_ID_RE,
	LANGUAGES,
	PAYMENT_ID_RE,
	stripLinks,
	toYmd,
} from './GenericFunctions';

const currencyOptions = Object.keys(CURRENCY_DECIMALS).map((c) => ({ name: c, value: c }));

const languageNames: Record<string, string> = {
	en: 'English',
	it: 'Italian',
	fr: 'French',
	de: 'German',
	es: 'Spanish',
	pt: 'Portuguese',
	ru: 'Russian',
	zh: 'Chinese',
	ja: 'Japanese',
	hi: 'Hindi',
	ko: 'Korean',
	tr: 'Turkish',
	id: 'Indonesian',
	ar: 'Arabic',
	vi: 'Vietnamese',
	pl: 'Polish',
};

const showInvoiceCreate = { resource: ['invoice'], operation: ['create'] };
const showPaymentCreate = { resource: ['payment'], operation: ['create'] };

export class Blokbay implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Blokbay',
		name: 'blokbay',
		icon: { light: 'file:../../icons/blokbay.svg', dark: 'file:../../icons/blokbay.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Create and manage Blokbay invoices payable in USDC and USDT',
		defaults: {
			name: 'Blokbay',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'blokbayApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Invoice', value: 'invoice' },
					{ name: 'Payment', value: 'payment' },
				],
				default: 'invoice',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['invoice'] } },
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Create and issue an invoice payable in USDC or USDT',
						action: 'Create an invoice',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get an invoice by its ID',
						action: 'Get an invoice',
					},
					{
						name: 'Get by External Reference',
						value: 'getByExternalRef',
						description: 'Find the invoices created with an external reference',
						action: 'Get invoices by external reference',
					},
					{
						name: 'Void',
						value: 'void',
						description: 'Cancel an open invoice and its payment link',
						action: 'Void an invoice',
					},
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['payment'] } },
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Create a payment page for an amount',
						action: 'Create a payment',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get a payment by its ID',
						action: 'Get a payment',
					},
				],
				default: 'create',
			},

			// ---------- Invoice: create ----------
			{
				displayName: 'Customer Name',
				name: 'customerName',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: showInvoiceCreate },
				description: 'Name of the customer (company or person)',
			},
			{
				displayName: 'Customer Email',
				name: 'customerEmail',
				type: 'string',
				placeholder: 'name@email.com',
				required: true,
				default: '',
				displayOptions: { show: showInvoiceCreate },
			},
			{
				displayName: 'Currency',
				name: 'currency',
				type: 'options',
				options: currencyOptions,
				default: 'USD',
				displayOptions: { show: showInvoiceCreate },
				description: 'Currency of the invoice. The customer pays the equivalent in USDC or USDT.',
			},
			{
				displayName: 'Lines Input',
				name: 'linesMode',
				type: 'options',
				options: [
					{ name: 'Fields', value: 'fields', description: 'Enter each line in the node' },
					{ name: 'JSON', value: 'json', description: 'Pass an array of lines, for example from another app' },
				],
				default: 'fields',
				displayOptions: { show: showInvoiceCreate },
			},
			{
				displayName: 'Lines',
				name: 'lines',
				type: 'fixedCollection',
				placeholder: 'Add Line',
				typeOptions: { multipleValues: true },
				default: {},
				displayOptions: { show: { ...showInvoiceCreate, linesMode: ['fields'] } },
				options: [
					{
						displayName: 'Line',
						name: 'line',
						values: [
							{
								displayName: 'Description',
								name: 'description',
								type: 'string',
								default: '',
							},
							{
								displayName: 'Quantity',
								name: 'quantity',
								type: 'number',
								typeOptions: { numberPrecision: 3, minValue: 0 },
								default: 1,
							},
							{
								displayName: 'Unit Price',
								name: 'unitPrice',
								type: 'string',
								default: '',
								placeholder: '100.00',
								description:
									'Net unit price in the invoice currency, with at most its decimals (none for JPY)',
							},
							{
								displayName: 'Tax Rate (%)',
								name: 'taxRate',
								type: 'number',
								typeOptions: { minValue: 0, maxValue: 100, numberPrecision: 2 },
								default: 0,
							},
						],
					},
				],
			},
			{
				displayName: 'Lines (JSON)',
				name: 'linesJson',
				type: 'json',
				default:
					'[\n  { "description": "Consulting", "quantity": 1, "unit_price": "100.00", "tax_rate": 0 }\n]',
				displayOptions: { show: { ...showInvoiceCreate, linesMode: ['json'] } },
				description:
					'Array of 1 to 50 lines with description, quantity, unit_price and tax_rate (0-100)',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: showInvoiceCreate },
				options: [
					{
						displayName: 'Coins',
						name: 'coins',
						type: 'multiOptions',
						options: [
							{ name: 'USDC', value: 'USDC' },
							{ name: 'USDT', value: 'USDT' },
						],
						default: [],
						description: 'Coins accepted for this invoice. Empty means both.',
					},
					{
						displayName: 'Customer Address',
						name: 'customerAddress',
						type: 'string',
						typeOptions: { rows: 2 },
						default: '',
					},
					{
						displayName: 'Customer Tax ID',
						name: 'customerTaxId',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Due Date',
						name: 'dueDate',
						type: 'dateTime',
						default: '',
					},
					{
						displayName: 'Due in Days',
						name: 'dueDays',
						type: 'number',
						typeOptions: { minValue: 0 },
						default: 30,
						description: 'Used only when Due Date is empty',
					},
					{
						displayName: 'External Reference',
						name: 'externalRef',
						type: 'string',
						default: '',
						placeholder: 'invoiceninja:123',
						description:
							'Your own reference (max 100 characters), used to find the invoice again and to match webhooks',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Same key = same invoice: a retry never creates a second invoice (max 100 characters)',
					},
					{
						displayName: 'Issue Date',
						name: 'issueDate',
						type: 'dateTime',
						default: '',
					},
					{
						displayName: 'Language',
						name: 'lang',
						type: 'options',
						options: LANGUAGES.map((l) => ({ name: languageNames[l] ?? l, value: l })),
						default: 'en',
						description: 'Language of the invoice page and PDF',
					},
					{
						displayName: 'Notes',
						name: 'notes',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
					},
					{
						displayName: 'Number',
						name: 'number',
						type: 'string',
						default: '',
						description:
							'Invoice number (letters, digits and / . _ -, max 40). Empty = next Blokbay number.',
					},
					{
						displayName: 'Retry Without Number on Conflict',
						name: 'retryWithoutNumber',
						type: 'boolean',
						default: true,
						description:
							'Whether to create the invoice with the next Blokbay number when the number is already used (error 409 number)',
					},
					{
						displayName: 'Send Email From Blokbay',
						name: 'send',
						type: 'boolean',
						default: false,
						description:
							'Whether Blokbay emails the invoice to the customer. Keep it off when your accounting app sends the invoice with the payment link.',
					},
					{
						displayName: 'Series',
						name: 'series',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Strip Web Addresses',
						name: 'stripLinks',
						type: 'boolean',
						default: true,
						description:
							'Whether to remove web addresses and domain names from names, lines and notes (the API refuses them)',
					},
				],
			},

			// ---------- Invoice: get, void ----------
			{
				displayName: 'Invoice ID',
				name: 'invoiceId',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'inv_...',
				displayOptions: { show: { resource: ['invoice'], operation: ['get', 'void'] } },
			},
			{
				displayName: 'External Reference',
				name: 'externalRef',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'invoiceninja:123',
				displayOptions: { show: { resource: ['invoice'], operation: ['getByExternalRef'] } },
			},
			{
				displayName: 'Return Only the Latest',
				name: 'latestOnly',
				type: 'boolean',
				default: true,
				displayOptions: { show: { resource: ['invoice'], operation: ['getByExternalRef'] } },
				description: 'Whether to return only the most recent invoice with this reference',
			},

			// ---------- Payment ----------
			{
				displayName: 'Amount',
				name: 'amount',
				type: 'string',
				required: true,
				default: '',
				placeholder: '49.90',
				displayOptions: { show: showPaymentCreate },
				description: 'Amount with at most the decimals of the currency (none for JPY), from 1 USD',
			},
			{
				displayName: 'Currency',
				name: 'currency',
				type: 'options',
				options: currencyOptions,
				default: 'USD',
				displayOptions: { show: showPaymentCreate },
			},
			{
				displayName: 'Additional Fields',
				name: 'paymentFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: showPaymentCreate },
				options: [
					{
						displayName: 'Cancel URL',
						name: 'urlCancel',
						type: 'string',
						default: '',
						description: 'Where the buyer goes back when leaving the payment page',
					},
					{
						displayName: 'Customer Email',
						name: 'customerEmail',
						type: 'string',
						placeholder: 'name@email.com',
						default: '',
					},
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						default: '',
						description: 'Shown on the payment page (max 200 characters)',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Reference',
						name: 'reference',
						type: 'string',
						default: '',
						description: 'Your order reference (max 100 characters)',
					},
					{
						displayName: 'Success URL',
						name: 'urlSuccess',
						type: 'string',
						default: '',
						description: 'Where the buyer goes after paying',
					},
				],
			},
			{
				displayName: 'Payment ID',
				name: 'paymentId',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'gp_...',
				displayOptions: { show: { resource: ['payment'], operation: ['get'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const base = await getApiBase(this);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const push = (json: IDataObject) => out.push({ json, pairedItem: { item: i } });

				if (resource === 'invoice' && operation === 'create') {
					push(await createInvoice.call(this, i, base));
				} else if (resource === 'invoice' && (operation === 'get' || operation === 'void')) {
					const id = String(this.getNodeParameter('invoiceId', i)).trim();
					if (!INVOICE_ID_RE.test(id)) {
						throw new NodeOperationError(this.getNode(), `"${id}" is not a Blokbay invoice ID`, {
							itemIndex: i,
						});
					}
					const res =
						operation === 'get'
							? await blokbayRequest(this, 'GET', `/api/v1/invoices/${id}`)
							: await blokbayRequest(this, 'POST', `/api/v1/invoices/${id}/void`, { body: {} });
					push(assertInvoice(this, assertOk(this, res, i), base, i));
				} else if (resource === 'invoice' && operation === 'getByExternalRef') {
					const ref = String(this.getNodeParameter('externalRef', i)).trim();
					const latestOnly = this.getNodeParameter('latestOnly', i, true) as boolean;
					const res = await blokbayRequest(this, 'GET', '/api/v1/invoices', {
						qs: { external_ref: ref },
					});
					const list = (assertOk(this, res, i).data as IDataObject[]) || [];
					const found = list.filter((x) => x && x.external_ref === ref);
					for (const inv of latestOnly ? found.slice(0, 1) : found) {
						push(assertInvoice(this, inv, base, i));
					}
				} else if (resource === 'payment' && operation === 'create') {
					push(await createPayment.call(this, i));
				} else if (resource === 'payment' && operation === 'get') {
					const id = String(this.getNodeParameter('paymentId', i)).trim();
					if (!PAYMENT_ID_RE.test(id)) {
						throw new NodeOperationError(this.getNode(), `"${id}" is not a Blokbay payment ID`, {
							itemIndex: i,
						});
					}
					push(assertOk(this, await blokbayRequest(this, 'GET', `/api/v1/payments/${id}`), i));
				} else {
					throw new NodeOperationError(
						this.getNode(),
						`Unsupported operation ${resource}.${operation}`,
						{ itemIndex: i },
					);
				}
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				const known = error instanceof NodeApiError || error instanceof NodeOperationError;
				const failure = known
					? (error as NodeApiError | NodeOperationError)
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
				throw failure;
			}
		}
		return [out];
	}
}

async function createInvoice(this: IExecuteFunctions, i: number, base: string): Promise<IDataObject> {
	const currency = this.getNodeParameter('currency', i) as string;
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	const clean = extra.stripLinks === false ? (v: unknown) => String(v ?? '').trim() : stripLinks;

	const rawLines: IDataObject[] = [];
	if ((this.getNodeParameter('linesMode', i) as string) === 'json') {
		let value = this.getNodeParameter('linesJson', i) as unknown;
		if (typeof value === 'string') {
			try {
				value = JSON.parse(value);
			} catch {
				throw new NodeOperationError(this.getNode(), 'Lines (JSON) is not valid JSON', {
					itemIndex: i,
				});
			}
		}
		if (!Array.isArray(value)) {
			throw new NodeOperationError(this.getNode(), 'Lines (JSON) must be an array of lines', {
				itemIndex: i,
			});
		}
		for (const l of value as IDataObject[]) {
			rawLines.push({
				description: l.description,
				quantity: l.quantity ?? 1,
				unit_price: l.unit_price ?? l.unitPrice,
				tax_rate: l.tax_rate ?? l.taxRate ?? 0,
			});
		}
	} else {
		const fc = this.getNodeParameter('lines', i, {}) as { line?: IDataObject[] };
		for (const l of fc.line || []) {
			rawLines.push({
				description: l.description,
				quantity: l.quantity,
				unit_price: l.unitPrice,
				tax_rate: l.taxRate,
			});
		}
	}
	if (rawLines.length < 1 || rawLines.length > 50) {
		throw new NodeOperationError(this.getNode(), 'An invoice needs from 1 to 50 lines', {
			itemIndex: i,
		});
	}
	const lines = rawLines.map((l, n) => {
		const unitPrice = formatAmount(l.unit_price, currency);
		const quantity = formatQuantity(l.quantity);
		const taxRate = Number(l.tax_rate ?? 0);
		const description = clean(l.description).slice(0, 300);
		if (!description || unitPrice === null || quantity === null || !(taxRate >= 0 && taxRate <= 100)) {
			throw new NodeOperationError(
				this.getNode(),
				`Line ${n + 1}: description, quantity above 0, unit price in ${currency} and tax rate 0-100 are required`,
				{ itemIndex: i },
			);
		}
		return { description, quantity, unit_price: unitPrice, tax_rate: taxRate };
	});

	const customer: IDataObject = {
		name: clean(this.getNodeParameter('customerName', i)),
		email: String(this.getNodeParameter('customerEmail', i)).trim(),
	};
	if (extra.customerAddress) customer.address = clean(extra.customerAddress);
	if (extra.customerTaxId) customer.tax_id = clean(extra.customerTaxId);

	const body: IDataObject = { customer, currency, lines, send: extra.send === true };
	if (extra.lang) body.lang = extra.lang;
	if (Array.isArray(extra.coins) && extra.coins.length) body.coins = extra.coins;
	const issue = toYmd(extra.issueDate);
	if (issue) body.issue_date = issue;
	const due = toYmd(extra.dueDate);
	if (due) body.due_date = due;
	else if (extra.dueDays !== undefined && extra.dueDays !== '') body.due_days = Number(extra.dueDays);
	if (extra.notes) body.notes = clean(extra.notes).slice(0, 2000);
	const number = cleanNumber(extra.number);
	if (number) body.number = number;
	if (extra.series) body.series = cleanNumber(extra.series);
	if (extra.externalRef) body.external_ref = String(extra.externalRef).trim().slice(0, 100);

	const key = String(extra.idempotencyKey || '').trim();
	let res = await blokbayRequest(this, 'POST', '/api/v1/invoices', { body, idempotencyKey: key });
	if (
		res.statusCode === 409 &&
		res.body.error === 'number' &&
		number &&
		extra.retryWithoutNumber !== false
	) {
		// Number already used on Blokbay: create it with the next Blokbay number, with a different key.
		delete body.number;
		res = await blokbayRequest(this, 'POST', '/api/v1/invoices', {
			body,
			idempotencyKey: key ? `${key.slice(0, 92)}:nonum` : '',
		});
	}
	return assertInvoice(this, assertOk(this, res, i), base, i);
}

async function createPayment(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const currency = this.getNodeParameter('currency', i) as string;
	const amount = formatAmount(this.getNodeParameter('amount', i), currency);
	if (amount === null) {
		throw new NodeOperationError(this.getNode(), `Amount must be a ${currency} amount`, {
			itemIndex: i,
		});
	}
	const f = this.getNodeParameter('paymentFields', i, {}) as IDataObject;
	const body: IDataObject = { amount, currency };
	if (f.reference) body.reference = String(f.reference).slice(0, 100);
	if (f.description) body.description = String(f.description).slice(0, 200);
	if (f.customerEmail) body.customer_email = String(f.customerEmail).trim();
	if (f.urlSuccess) body.url_success = String(f.urlSuccess).trim();
	if (f.urlCancel) body.url_cancel = String(f.urlCancel).trim();
	const res = await blokbayRequest(this, 'POST', '/api/v1/payments', {
		body,
		idempotencyKey: String(f.idempotencyKey || '').trim(),
	});
	const payment = assertOk(this, res, i);
	if (!PAYMENT_ID_RE.test(String(payment.id || ''))) {
		throw new NodeOperationError(this.getNode(), 'Unexpected payment returned by the Blokbay API', {
			itemIndex: i,
		});
	}
	return payment;
}
