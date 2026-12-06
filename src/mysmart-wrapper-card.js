import { LitElement, html, css, nothing } from 'lit';

// Defaults for `scroll: true`. The offset is the height of everything above the
// scroll area (pop-up margin, header row, tab bar). It can be set per card
// (`scroll: { offset: 200px }`) or for a whole theme/view with the CSS variable
// --mysmart-scroll-offset. The space under the area is taken from
// --mysmart-navbar-space, which mysmart-floating-navbar sets to the height it
// covers, so the last card never ends up behind the navbar.
// `offset: auto` measures where the area starts instead, so it follows content
// above it that comes and goes (an alert, a description that wraps).
const SCROLL_DEFAULTS = {
    offset: 'var(--mysmart-scroll-offset, 232px)',
    min_height: '260px',
    fade: '28px',
    // Side room outside the card column. Shadows need ~4px; a full-width
    // child (like an edge-to-edge strip) needs the parent's side padding.
    bleed: '4px',
};

const toCssLength = (value) => (typeof value === 'number' ? `${value}px` : value);

class MySmartWrapperCard extends LitElement {
    static get properties() {
        return {
            hass: { type: Object },
            config: { type: Object },
            preview: { type: Boolean },
        };
    }

    constructor() {
        super();
        this._cards = [];
    }

    setConfig(config) {
        if (!config) {
            throw new Error("Invalid configuration");
        }

        // Ensure we don't unnecessarily recreate cards if the cards config hasn't changed
        const cardsChanged = JSON.stringify(this.config?.cards) !== JSON.stringify(config.cards);

        this.config = {
            card_style: "",
            column: 1,
            "cell-gap": "var(--custom-layout-card-padding, 8px)",
            cards: [],
            ...config,
        };

        if (cardsChanged || this._cards.length === 0) {
            this._createCards();
        }
    }

    async _createCards() {
        if (!this.config.cards || !Array.isArray(this.config.cards)) {
            this._cards = [];
            return;
        }

        // hui-card is the element HA's own stacks use. It supports the
        // `visibility:` option on every child card, so no conditional card is needed.
        const useHuiCard = !!customElements.get('hui-card');

        let helpers;
        if (!useHuiCard && window.loadCardHelpers) {
            helpers = await window.loadCardHelpers();
        }

        this._cards = this.config.cards.map((cardConfig) =>
            useHuiCard ? this._createHuiCard(cardConfig) : this._createLegacyCard(cardConfig, helpers)
        );

        this.requestUpdate();
    }

    _createHuiCard(cardConfig) {
        const element = document.createElement('hui-card');
        element.hass = this.hass;
        element.preview = !!this.preview;
        element.config = cardConfig;
        element.load();
        return element;
    }

    _createLegacyCard(cardConfig, helpers) {
        let element;
        try {
            if (helpers && helpers.createCardElement) {
                element = helpers.createCardElement(cardConfig);
            } else {
                const tag = cardConfig.type.startsWith("custom:")
                    ? cardConfig.type.substring(7)
                    : `hui-${cardConfig.type}-card`;
                element = document.createElement(tag);
                element.setConfig(cardConfig);
            }
            if (this.hass) {
                element.hass = this.hass;
            }
        } catch (e) {
            console.error("Error creating card element:", e);
            element = document.createElement("hui-error-card");
            if (element.setConfig) {
                element.setConfig({
                    type: 'error',
                    error: e.message,
                    origConfig: cardConfig
                });
            }
        }
        return element;
    }

    set hass(hass) {
        const first = !this._hass;
        this._hass = hass;
        // Children are only attached once hass is known (see render), so the
        // first hass has to trigger a render.
        if (first && hass) this.requestUpdate();
        // A state change can show or hide a card above the area
        if (this._isAutoOffset()) this._scheduleMeasure();
        if (this._cards) {
            this._cards.forEach((card) => {
                if (card) {
                    card.hass = hass;
                }
            });
        }
    }

    get hass() {
        return this._hass;
    }

    connectedCallback() {
        super.connectedCallback();
        if (this._isAutoOffset()) this._scheduleMeasure();
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._teardownAutoOffset();
    }

    _isAutoOffset() {
        const scroll = this.config?.scroll;
        return !!scroll && typeof scroll === 'object' && scroll.offset === 'auto';
    }

    // Watch for the area becoming visible (pop-up opens, tab is selected) and
    // for viewport changes. Each one triggers a measurement.
    _setupAutoOffset(wrapper) {
        if (this._observed === wrapper) return;
        this._teardownAutoOffset();
        this._observed = wrapper;
        this._io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) this._scheduleMeasure();
        });
        this._io.observe(wrapper);
        this._onResize = () => this._scheduleMeasure();
        window.addEventListener('resize', this._onResize);
    }

    _teardownAutoOffset() {
        this._io?.disconnect();
        this._io = undefined;
        this._observed = undefined;
        if (this._onResize) window.removeEventListener('resize', this._onResize);
        this._onResize = undefined;
    }

    // Read the area's top edge once it has stopped moving. A pop-up slides in,
    // so the value is only used after it stays the same for a few frames.
    _scheduleMeasure() {
        if (this._measuring) return;
        this._measuring = true;
        let last = null;
        let stable = 0;
        let frames = 0;
        const step = () => {
            const wrapper = this.shadowRoot?.querySelector('#wrapper');
            const rect = wrapper?.getBoundingClientRect();
            const visible = this.isConnected && rect && rect.width > 0 && rect.top < window.innerHeight && rect.bottom > 0;
            if (!visible) {
                this._measuring = false;
                return;
            }
            const top = Math.round(rect.top);
            stable = top === last ? stable + 1 : 0;
            last = top;
            if (stable >= 3) {
                this._measuring = false;
                const offset = `${Math.max(0, top)}px`;
                if (this._autoOffset !== offset) {
                    this._autoOffset = offset;
                    this.requestUpdate();
                }
                return;
            }
            if (++frames < 120) requestAnimationFrame(step);
            else this._measuring = false;
        };
        requestAnimationFrame(step);
    }

    updated(changed) {
        const wrapper = this.shadowRoot?.querySelector('#wrapper');
        if (this._isAutoOffset() && wrapper) this._setupAutoOffset(wrapper);
        else if (!this._isAutoOffset()) this._teardownAutoOffset();

        if (changed.has('preview') && this._cards) {
            this._cards.forEach((card) => {
                if (card && 'preview' in card) {
                    card.preview = !!this.preview;
                }
            });
        }
    }

    _scrollStyle() {
        const scroll = this.config.scroll;
        if (!scroll) return { cls: '', style: '' };
        const opts = { ...SCROLL_DEFAULTS, ...(typeof scroll === 'object' ? scroll : {}) };
        if (opts.offset === 'auto') opts.offset = this._autoOffset ?? SCROLL_DEFAULTS.offset;
        const vars = [
            `--wrapper-scroll-offset: ${toCssLength(opts.offset)};`,
            `--wrapper-scroll-min-height: ${toCssLength(opts.min_height)};`,
            `--wrapper-scroll-fade: ${toCssLength(opts.fade)};`,
            `--wrapper-scroll-bleed: ${toCssLength(opts.bleed)};`,
        ];
        if (opts.height !== undefined) {
            vars.push(`--wrapper-scroll-height: ${toCssLength(opts.height)};`);
        }
        return { cls: 'scroll', style: vars.join(' ') };
    }

    render() {
        if (!this.config || !this._cards) {
            return html``;
        }

        // Process custom styles for the wrapper
        let customStyle = '';
        if (this.config.card_style) {
            if (typeof this.config.card_style === 'string') {
                customStyle = this.config.card_style;
            } else if (typeof this.config.card_style === 'object') {
                customStyle = Object.entries(this.config.card_style)
                    .map(([key, value]) => `${key}: ${value};`)
                    .join(' ');
            }
        }

        const configuredColumns = Number(this.config.column);
        const columns = Number.isInteger(configuredColumns) && configuredColumns > 0
            ? configuredColumns
            : 1;
        const configuredCellGap = this.config['cell-gap'] ?? this.config.cell_gap;
        const cellGap = typeof configuredCellGap === 'number'
            ? `${configuredCellGap}px`
            : configuredCellGap || 'var(--custom-layout-card-padding, 8px)';

        const layoutStyle = `grid-template-columns: repeat(${columns}, minmax(0, 1fr)); gap: ${cellGap};`;
        const scroll = this._scrollStyle();

        return html`
      <div id="wrapper" class="${scroll.cls}" style="${layoutStyle} ${scroll.style} ${customStyle}">
        ${this._hass ? this._cards : nothing}
      </div>
    `;
    }

    static get styles() {
        return css`
      #wrapper {
        display: grid;
        align-content: start;
      }

      #wrapper > * {
        min-width: 0;
      }

      /* Scroll area: fixed height under a header or tab bar, content scrolls
         inside it and fades out at the bottom edge. dvh follows the mobile
         browser's address bar; vh is the fallback for older browsers. */
      #wrapper.scroll {
        height: var(--wrapper-scroll-height, calc(100vh - var(--wrapper-scroll-offset) - var(--mysmart-navbar-space, 0px)));
        height: var(--wrapper-scroll-height, calc(100dvh - var(--wrapper-scroll-offset) - var(--mysmart-navbar-space, 0px)));
        min-height: var(--wrapper-scroll-min-height);
        overflow-x: hidden;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        overscroll-behavior: contain;
        scrollbar-width: none;
        /* The area reaches past the column by the bleed, and the padding puts
           the cards back in place. Shadows, outlines and cards that bleed to
           the edge on purpose are then not clipped by overflow-x. */
        padding: 0 var(--wrapper-scroll-bleed) var(--wrapper-scroll-fade);
        margin: 0 calc(-1 * var(--wrapper-scroll-bleed));
        box-sizing: border-box;
        -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - var(--wrapper-scroll-fade)), transparent);
        mask-image: linear-gradient(to bottom, #000 calc(100% - var(--wrapper-scroll-fade)), transparent);
      }

      #wrapper.scroll::-webkit-scrollbar {
        display: none;
      }
    `;
    }

    // Hook into Home Assistant's native vertical-stack editor for a beautiful UI!
    static async getConfigElement() {
        let cls = customElements.get('hui-vertical-stack-card');
        if (!cls) {
            const helpers = await window.loadCardHelpers();
            helpers.createCardElement({ type: 'vertical-stack', cards: [] });
            await customElements.whenDefined('hui-vertical-stack-card');
            cls = customElements.get('hui-vertical-stack-card');
        }

        const configElement = await cls.getConfigElement();

        const originalSetConfig = configElement.setConfig;
        configElement.setConfig = function (config) {
            originalSetConfig.call(this, {
                type: config.type,
                title: config.title,
                cards: config.cards || [],
            });
            this._config = {
                ...this._config,
                card_style: config.card_style || "",
                column: config.column ?? 1,
                "cell-gap": config['cell-gap'] ?? config.cell_gap ?? "var(--custom-layout-card-padding, 8px)",
                ...(config.scroll !== undefined ? { scroll: config.scroll } : {}),
            };
        };

        return configElement;
    }

    static getStubConfig() {
        return {
            cards: [],
            column: 1,
            "cell-gap": "var(--custom-layout-card-padding, 8px)",
            card_style: {
                background: "transparent"
            }
        };
    }
}

customElements.define('mysmart-wrapper-card', MySmartWrapperCard);

window.customCards = window.customCards || [];
window.customCards.push({
    type: "mysmart-wrapper-card",
    name: "MySmart Wrapper",
    preview: true,
    description: "A magical container that wraps other cards and lets you apply custom CSS."
});
