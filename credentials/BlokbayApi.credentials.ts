import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class BlokbayApi implements ICredentialType {
	name = 'blokbayApi';

	displayName = 'Blokbay API';

	icon: Icon = { light: 'file:../icons/blokbay.svg', dark: 'file:../icons/blokbay.dark.svg' };

	documentationUrl = 'https://blokbay.com/docs/api#invoices';

	properties: INodeProperties[] = [
		{
			displayName: 'API URL',
			name: 'apiUrl',
			type: 'string',
			default: 'https://blokbay.com',
			required: true,
			description:
				'Base URL of the Blokbay API. Keep https://blokbay.com unless you test against another server.',
		},
		{
			displayName: 'Secret Key',
			name: 'secretKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'sk_live_...',
			description: 'Secret API key from your Blokbay settings (API section). Starts with sk_live_.',
		},
		{
			displayName: 'Webhook Signing Secret',
			name: 'webhookSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			placeholder: 'whsec_...',
			description:
				'Signing secret of your Blokbay webhook (starts with whsec_). Used by the Blokbay Trigger node to verify the Blokbay-Signature header.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.secretKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.apiUrl.replace(/\\/+$/, "")}}',
			url: '/api/v1/invoices',
			method: 'GET',
			qs: { limit: 1 },
		},
	};
}
