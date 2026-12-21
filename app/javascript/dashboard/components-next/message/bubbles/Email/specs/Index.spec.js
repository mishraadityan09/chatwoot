import { defineComponent, ref } from 'vue';
import { mount } from '@vue/test-utils';
import EmailBubble from '../Index.vue';
import { provideMessageContext } from '../../../provider.js';
import { MESSAGE_TYPES } from '../../../constants';

vi.mock('dashboard/composables/useTranslations', async () => {
  const { ref: makeRef } = await import('vue');
  return {
    useTranslations: () => ({
      hasTranslations: makeRef(false),
      translationContent: makeRef(''),
    }),
  };
});

const html = '<p>Latest reply</p><div class="gmail_quote">Older reply</div>';

const mountBubble = contentAttributes => {
  const Host = defineComponent({
    components: { EmailBubble },
    setup() {
      provideMessageContext({
        content: ref('Latest reply'),
        contentAttributes: ref({
          email: {
            htmlContent: { full: html },
            textContent: { full: 'Latest reply' },
          },
          ...contentAttributes,
        }),
        attachments: ref([]),
        messageType: ref(MESSAGE_TYPES.OUTGOING),
        showingOriginal: ref(false),
      });
    },
    template: '<EmailBubble />',
  });

  return mount(Host, {
    global: {
      mocks: { $store: { getters: { getSelectedChatAttachments: [] } } },
      stubs: {
        BaseBubble: { template: '<div><slot /></div>' },
        EmailMeta: true,
        AttachmentChips: true,
        TranslationToggle: true,
        Icon: true,
      },
    },
  });
};

describe('Email bubble', () => {
  it('collapses quoted history behind the toggle for regular emails', () => {
    const wrapper = mountBubble({});
    const letter = wrapper.find('.letter-render');

    expect(letter.text()).toContain('Latest reply');
    expect(letter.text()).not.toContain('Older reply');
    expect(wrapper.text()).toContain('CHAT_LIST.SHOW_QUOTED_TEXT');
  });

  // FlightsMojo (FM-43): a plain-text email (no HTML part) gets clickable links
  it('turns URLs in a plain-text email into links that open in a new tab', () => {
    const wrapper = mountBubble({
      email: {
        textContent: { full: 'Please check\nhttps://a.com/task?id=1' },
      },
    });
    const link = wrapper.find('.letter-render a');

    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('https://a.com/task?id=1');
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');
  });

  it('leaves the links of an HTML email as they are', () => {
    const wrapper = mountBubble({
      email: {
        htmlContent: {
          full: '<p>Plain https://a.com and <a href="https://b.com">B</a></p>',
        },
        textContent: { full: 'Plain https://a.com and B' },
      },
    });
    const hrefs = wrapper
      .findAll('.letter-render a')
      .map(a => a.attributes('href'));

    expect(hrefs).toEqual(['https://b.com']);
  });

  it('shows the full body for a forwarded email', () => {
    const wrapper = mountBubble({ forwardedMessageId: 501 });
    const letter = wrapper.find('.letter-render');

    expect(letter.text()).toContain('Latest reply');
    expect(letter.text()).toContain('Older reply');
    expect(wrapper.text()).not.toContain('CHAT_LIST.SHOW_QUOTED_TEXT');
  });
});
