import type { AssistedBillKind } from './assistedBills';

export const BILL_PROVIDER_GUIDE_GROUPS = [
  { id: 'stores', label: 'App stores and devices' },
  { id: 'streaming', label: 'Streaming and music' },
  { id: 'internet', label: 'Internet and TV' },
  { id: 'wireless', label: 'Wireless' },
  { id: 'other', label: 'Other subscriptions' },
] as const;

export type BillProviderGuideGroup = (typeof BILL_PROVIDER_GUIDE_GROUPS)[number]['id'];
type Guide = { title: string; url: string; detail: string };
type BillProvider = {
  id: string;
  name: string;
  group: BillProviderGuideGroup;
  aliases?: readonly string[];
  cancel?: Guide;
  negotiate?: Guide;
};

// Public help articles. Some providers localize their instructions by region.
// Keep links independent of any bill or account.
const providers: readonly BillProvider[] = [
  {
    id: 'apple', name: 'Apple App Store', group: 'stores', aliases: ['iTunes', 'Apple Account', 'apple.com/bill', 'iPhone', 'iPad'],
    cancel: {
      title: 'Cancel a subscription from Apple', url: 'https://support.apple.com/en-us/118428',
      detail: 'Use Apple’s guide when your receipt shows Apple as the biller. It covers subscription settings on Apple devices and Windows.',
    },
  },
  {
    id: 'google-play', name: 'Google Play', group: 'stores', aliases: ['Play Store', 'Google Payments', 'Android'],
    cancel: {
      title: 'Cancel, pause, or change a subscription on Google Play', url: 'https://support.google.com/googleplay/answer/7018481',
      detail: 'Use the Google Account that originally subscribed. The guide explains where to find subscriptions and what happens after cancellation.',
    },
  },
  {
    id: 'roku', name: 'Roku', group: 'stores', aliases: ['Roku Pay', 'Roku Channel', 'Roku TV'],
    cancel: {
      title: 'Manage or cancel subscriptions on Roku', url: 'https://support.roku.com/article/manage-or-cancel-subscriptions',
      detail: 'Check whether Roku bills you. Roku explains how to manage Roku-billed subscriptions and when to contact the service directly.',
    },
  },
  {
    id: 'netflix', name: 'Netflix', group: 'streaming',
    cancel: {
      title: 'How to cancel Netflix', url: 'https://help.netflix.com/en/node/407',
      detail: 'Netflix explains cancellation for a direct subscription and what to do when a billing partner handles the charge.',
    },
  },
  {
    id: 'hulu', name: 'Hulu', group: 'streaming', aliases: ['Hulu Live TV', 'Disney Bundle'],
    cancel: {
      title: 'How to cancel Hulu', url: 'https://help.hulu.com/article/hulu-cancel-hulu-subscription',
      detail: 'Check who bills you for Hulu. The guide covers Hulu billing, bundles and subscriptions managed by a third party.',
    },
  },
  {
    id: 'disney-plus', name: 'Disney+', group: 'streaming', aliases: ['Disney Plus', 'DisneyPlus', 'Disney Bundle'],
    cancel: {
      title: 'How to cancel Disney+', url: 'https://help.disneyplus.com/article/disneyplus-cancel',
      detail: 'Follow the Disney+ steps for a direct subscription. If a partner bills you, contact that partner. Cancelling leaves your Disney+ account open.',
    },
  },
  {
    id: 'paramount-plus', name: 'Paramount+', group: 'streaming', aliases: ['Paramount Plus', 'ParamountPlus'],
    cancel: {
      title: 'How can I cancel my Paramount+ subscription?', url: 'https://help.paramountplus.com/s/article/PD-How-can-I-cancel-my-Paramount-subscription',
      detail: 'Choose where you signed up. Paramount+ lists separate steps for direct billing, app stores, Roku and Prime Video Channels.',
    },
  },
  {
    id: 'hbo-max', name: 'HBO Max', group: 'streaming', aliases: ['Max', 'MAX', 'HBO', 'Warner'],
    cancel: {
      title: 'How do I cancel HBO Max?', url: 'https://help.hbomax.com/us/Answer/Detail/000002526',
      detail: 'Find your billing provider first. The guide routes direct and third-party subscriptions to the appropriate instructions.',
    },
  },
  {
    id: 'peacock', name: 'Peacock', group: 'streaming', aliases: ['NBC', 'Peacock TV'],
    cancel: {
      title: 'How do I cancel my Peacock plan?', url: 'https://www.peacocktv.com/help/article/cancellation',
      detail: 'Follow Peacock’s steps for a direct subscription or use the company listed as the biller on your receipt.',
    },
  },
  {
    id: 'spotify', name: 'Spotify', group: 'streaming', aliases: ['Spotify Premium'],
    cancel: {
      title: 'How to cancel Premium plans', url: 'https://support.spotify.com/us/article/cancel-premium/',
      detail: 'The guide explains direct Premium cancellation, plan manager controls, and subscriptions billed through a partner.',
    },
  },
  {
    id: 'youtube', name: 'YouTube Premium', group: 'streaming', aliases: ['YouTube Music Premium', 'Google YouTube'],
    cancel: {
      title: 'Cancel YouTube Premium or YouTube Music Premium', url: 'https://support.google.com/youtube/answer/6308278',
      detail: 'Use YouTube’s cancellation guide for Premium or Music Premium. Check the biller if you subscribed through an app store.',
    },
  },
  {
    id: 'youtube-tv', name: 'YouTube TV', group: 'streaming',
    cancel: {
      title: 'Cancel or pause your YouTube TV membership', url: 'https://support.google.com/youtubetv/answer/7129668',
      detail: 'Use this guide for YouTube TV. It explains how to cancel or pause a membership and how long access lasts afterward.',
    },
  },
  {
    id: 'fubo', name: 'Fubo', group: 'streaming', aliases: ['FuboTV', 'Fubo TV'],
    cancel: {
      title: 'How do I cancel my Fubo subscription?', url: 'https://support.fubo.tv/hc/en-us/articles/360021527991-How-do-I-Cancel-My-Fubo-Subscription',
      detail: 'Check whether Fubo or Roku bills you. Fubo explains the steps for each and how to confirm that the subscription was canceled.',
    },
  },
  {
    id: 'siriusxm', name: 'SiriusXM', group: 'streaming', aliases: ['Sirius XM'],
    cancel: {
      title: 'Manage or cancel service', url: 'https://www.siriusxm.com/help/manage-or-cancel-service',
      detail: 'Check who bills you. SiriusXM lists cancellation options for direct subscribers and explains how to cancel through a third-party biller.',
    },
  },
  {
    id: 'xfinity', name: 'Xfinity', group: 'internet', aliases: ['Comcast', 'Xfinity Internet', 'Xfinity TV'],
    cancel: {
      title: 'How to cancel, pause, or move your Xfinity services', url: 'https://www.xfinity.com/cancel',
      detail: 'Review the official service changes information and check any equipment return steps for your account.',
    },
    negotiate: {
      title: 'Understanding your Xfinity bill', url: 'https://www.xfinity.com/support/articles/new-bill-design',
      detail: 'Review your Xfinity charges before asking about the total price for keeping your current service.',
    },
  },
  {
    id: 'verizon-fios', name: 'Verizon Fios', group: 'internet', aliases: ['Verizon Home Internet', 'Fios Internet', 'Fios TV'],
    cancel: {
      title: 'How to disconnect your Verizon Fios service FAQs', url: 'https://www.verizon.com/support/residential/account/manage-service/cancel',
      detail: 'Use the Fios guide for home service disconnection, the final bill, and returning Verizon equipment.',
    },
    negotiate: {
      title: 'TV, Phone, Internet, Billing & Account', url: 'https://www.verizon.com/support/residential/home',
      detail: 'Use Verizon’s residential support for home billing and service questions.',
    },
  },
  {
    id: 'att-internet', name: 'AT&T Internet and U-verse TV', group: 'internet', aliases: ['ATT Fiber', 'AT&T Fiber', 'Uverse', 'AT&T Home Internet'],
    cancel: {
      title: 'Cancel your internet or U-verse TV service', url: 'https://www.att.com/support/article/my-account/KM1009500/',
      detail: 'This guide covers AT&T internet and U-verse TV. Check the provider’s cancellation process and equipment return steps.',
    },
    negotiate: {
      title: 'Bill & account support', url: 'https://www.att.com/support/my-account/',
      detail: 'Check your internet or TV charges and find support for billing and service questions.',
    },
  },
  {
    id: 'frontier', name: 'Frontier', group: 'internet', aliases: ['Frontier Fiber', 'Frontier Internet'],
    negotiate: {
      title: 'Billing Help Center', url: 'https://frontier.com/helpcenter/billing',
      detail: 'Review Frontier’s billing articles and support options before asking for the total cost of an alternative.',
    },
  },
  {
    id: 'optimum', name: 'Optimum', group: 'internet', aliases: ['Altice', 'Suddenlink', 'Optimum Internet'],
    negotiate: {
      title: 'Optimum Customer Service', url: 'https://www.optimum.net/support/',
      detail: 'Use the official account and billing resources to review charges and find Optimum’s support channels.',
    },
  },
  {
    id: 'centurylink', name: 'CenturyLink', group: 'internet', aliases: ['Century Link'],
    cancel: {
      title: 'How to cancel CenturyLink service', url: 'https://www.centurylink.com/home/help/account/how-to-cancel-your-centurylink-service.html',
      detail: 'Use CenturyLink’s US cancellation guide. Check its instructions for returning leased equipment and what to expect on the final bill.',
    },
    negotiate: {
      title: 'CenturyLink billing support', url: 'https://www.centurylink.com/home/help/account/billing.html',
      detail: 'Use CenturyLink’s billing resources to review charges before asking what it would cost to keep your current service.',
    },
  },
  {
    id: 'astound', name: 'Astound Broadband', group: 'internet',
    negotiate: {
      title: 'Astound billing help and support', url: 'https://www.astound.com/support/billing/',
      detail: 'Use Astound’s billing guide to understand your charges before asking about the total price of your service.',
    },
  },
  {
    id: 'att-wireless', name: 'AT&T Wireless', group: 'wireless', aliases: ['ATT', 'AT&T Mobility', 'AT&T Cellular'],
    cancel: {
      title: 'Cancel wireless service or remove a line', url: 'https://www.att.com/support/article/wireless/KM1008472/',
      detail: 'Choose the wireless guide for a line or mobile plan. Review number transfer, remaining device payments, and the final bill.',
    },
    negotiate: {
      title: 'Bill & account support', url: 'https://www.att.com/support/my-account/',
      detail: 'Review AT&T billing help and check line charges and existing device payments before discussing available rates.',
    },
  },
  {
    id: 't-mobile', name: 'T-Mobile', group: 'wireless', aliases: ['TMobile', 'T Mobile', 'T Life', 'Sprint'],
    cancel: {
      title: 'Cancel service support', url: 'https://www.t-mobile.com/support/account/cancel-service',
      detail: 'T-Mobile explains how to request cancellation and how number transfers, equipment, and final billing work.',
    },
    negotiate: {
      title: 'Your bill and what’s impacting it', url: 'https://www.t-mobile.com/support/account/whats-impacting-your-bill',
      detail: 'Check current charges before asking T-Mobile about the same service at a lower price.',
    },
  },
  {
    id: 'verizon-mobile', name: 'Verizon Wireless', group: 'wireless', aliases: ['Verizon Mobile', 'My Verizon'],
    cancel: {
      title: 'How to disconnect a mobile line or close your mobile phone account FAQs', url: 'https://www.verizon.com/support/disconnect-cancel-mobile/',
      detail: 'Use this guide for Verizon wireless lines and mobile accounts. Review what to expect on the final bill.',
    },
    negotiate: {
      title: 'Mobile billing and payments', url: 'https://www.verizon.com/support/billing-and-payments/',
      detail: 'Use Verizon’s wireless billing support to understand your charges and find the official options for billing questions.',
    },
  },
  {
    id: 'google-fi', name: 'Google Fi Wireless', group: 'wireless', aliases: ['Google Fi', 'Fi Wireless'],
    cancel: {
      title: 'Cancel your Google Fi service', url: 'https://support.google.com/fi/answer/6079398',
      detail: 'The guide covers ending Google Fi service, the final balance, and what to do if you are keeping your number.',
    },
  },
  {
    id: 'cricket', name: 'Cricket Wireless', group: 'wireless', aliases: ['Cricket'],
    negotiate: {
      title: 'Billing and Payments', url: 'https://www.cricketwireless.com/support/billing-and-payments',
      detail: 'Use Cricket’s billing and payment guides to check your plan charges before discussing available rates.',
    },
  },
  {
    id: 'chatgpt', name: 'ChatGPT', group: 'other', aliases: ['OpenAI', 'ChatGPT Plus', 'ChatGPT Pro'],
    cancel: {
      title: 'Canceling your ChatGPT subscription', url: 'https://help.openai.com/en/articles/7232927-canceling-your-chatgpt-subscription',
      detail: 'Use OpenAI’s public guidance for ChatGPT subscriptions. For Apple or Google Play billing, use the corresponding store’s subscription guide.',
    },
  },
  {
    id: 'patreon', name: 'Patreon', group: 'other', aliases: ['Patreon membership'],
    cancel: {
      title: 'Canceling a paid membership', url: 'https://support.patreon.com/hc/en-us/articles/360005502572-Canceling-a-paid-membership',
      detail: 'Patreon explains how to cancel a paid membership and find information about billing and access.',
    },
  },
  {
    id: 'dropbox', name: 'Dropbox', group: 'other', aliases: ['Dropbox Plus', 'Dropbox Professional', 'Dropbox Essentials'],
    cancel: {
      title: 'How to cancel or change an individual Dropbox subscription', url: 'https://help.dropbox.com/plans/downgrade-dropbox-individual-plans',
      detail: 'Use this guide for individual Dropbox plans. Check the original app store when it handles billing.',
    },
  },
  {
    id: 'playstation', name: 'PlayStation Plus', group: 'other', aliases: ['PS Plus', 'PlayStation Store', 'Sony'],
    cancel: {
      title: 'How to cancel PlayStation Plus', url: 'https://www.playstation.com/en-us/support/subscriptions/cancel-playstation-plus/',
      detail: 'The official guide explains subscription management on PlayStation consoles and when service ends after cancellation.',
    },
  },
  {
    id: 'microsoft-365', name: 'Microsoft 365', group: 'other', aliases: ['Microsoft365', 'Office 365'],
    cancel: {
      title: 'Cancel a Microsoft 365 subscription', url: 'https://support.microsoft.com/en-us/accounts-billing/subscriptions/cancel-a-microsoft-365-subscription',
      detail: 'Use the personal Microsoft account that bought the subscription. For Apple App Store, Google Play, or other retailer billing, contact the original biller.',
    },
  },
  {
    id: 'google-one', name: 'Google One', group: 'other', aliases: ['GoogleOne'],
    cancel: {
      title: 'Cancel your Google One membership', url: 'https://support.google.com/googleone/answer/9056360',
      detail: 'Google explains how to cancel and what happens to your storage. Choose the instructions for where you subscribed, including Apple billing and third-party plans.',
    },
  },
  {
    id: 'adobe', name: 'Adobe', group: 'other', aliases: ['Creative Cloud', 'Acrobat', 'Photoshop', 'Lightroom'],
    cancel: {
      title: 'Cancel your Adobe trial or subscription', url: 'https://helpx.adobe.com/account/individual/subscriptions-and-plans/renewals-and-cancellations/cancel-adobe-subscription.html',
      detail: 'For a plan purchased from Adobe, choose Manage plan and check any fee before confirming. Each plan has its own cancellation. Use the original biller for third-party plans.',
    },
  },
  {
    id: 'nytimes', name: 'The New York Times', group: 'other', aliases: ['NYTimes'],
    cancel: {
      title: 'Cancel your New York Times subscription', url: 'https://help.nytimes.com/115003007668-Manage-Account/360003499613-Cancel-Your-Subscription',
      detail: 'Use the Times guide for eligible digital or home delivery subscriptions billed by the Times. For app store or other third-party billing, contact that provider.',
    },
  },
];

export function billProviderGuide(providerId: string, kind: AssistedBillKind): Guide | undefined {
  return providers.find(({ id }) => id === providerId)?.[kind];
}

function searchText(value: string) {
  return value.toLowerCase().replace(/\b(disney|paramount)\+/g, '$1 plus ')
    .replace(/([a-z0-9])[-&]([a-z0-9])/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function searchBillProviderGuides(kind: AssistedBillKind, query = '', group?: BillProviderGuideGroup) {
  const terms = searchText(query).split(' ').filter(Boolean);
  return providers.flatMap((provider) => {
    const guide = provider[kind];
    if (!guide || (group && provider.group !== group)) return [];
    const groupLabel = BILL_PROVIDER_GUIDE_GROUPS.find(({ id }) => id === provider.group)?.label ?? '';
    const names = searchText([provider.name, groupLabel, ...(provider.aliases ?? [])].join(' ')).split(' ');
    if (!terms.every((term) => names.some((name) => name.startsWith(term)))) return [];
    return [{ id: provider.id, name: provider.name, group: provider.group, guide }];
  });
}
