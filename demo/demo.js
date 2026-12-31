/**
 * Stands in for the server in copies written by "php artisan store:export".
 * It drives the same markup the server renders, and mirrors ProductPurchase, CartPanel,
 * CatalogBrowser and CheckoutForm. The cart stays in this browser; orders are never sent.
 */
(() => {
    const { base, currency, phone, shipping, icons, products } = window.STORE_DEMO;
    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
    const escape = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
    const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
    const path = decodeURI(location.pathname).slice(base.length).replace(/^\/|\.html$|\/$/g, '');
    const productById = (id) => products.find((product) => product.id === id);

    // Money, as in Support/Money.php
    const amount = (value) => {
        const factor = 10 ** currency.decimals;
        const digits = value % factor === 0 ? 0 : currency.decimals;
        const text = (value / factor).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
        return digits === 3 && text.endsWith('0') ? text.slice(0, -1) : text;
    };
    const money = (value) => `<span class="money"><bdi>${amount(value)}</bdi> <small>${escape(currency.symbol)}</small></span>`;

    /* ---------- Cart ---------- */

    const KEY = `store-demo-cart:${base}`;
    let cart = [];

    const variantOf = (id) => {
        for (const product of products) {
            const variant = product.variants.find((item) => item.id === id);
            if (variant) return { product, variant };
        }
    };

    try {
        cart = JSON.parse(localStorage.getItem(KEY) || '[]').filter((line) => variantOf(line.id) && line.quantity > 0);
    } catch {
        cart = [];
    }

    const lines = () => cart.map((line) => {
        const { product, variant } = variantOf(line.id);
        const names = variant.values.map((id) => product.options.flatMap((option) => option.values).find((value) => value.id === id)?.name);
        return { ...line, product, variant, options: names.filter(Boolean).join('، '), total: variant.price * line.quantity };
    });
    const count = () => cart.reduce((sum, line) => sum + line.quantity, 0);

    /** Returns a message when the quantity cannot be sold. */
    const setQuantity = (id, quantity) => {
        const { stock } = variantOf(id).variant;
        if (quantity > stock) return stock ? `المتوفر من هذا المنتج ${stock} فقط.` : 'نفد هذا المنتج.';
        const line = cart.find((item) => item.id === id);
        if (quantity < 1) cart = cart.filter((item) => item.id !== id);
        else if (line) line.quantity = quantity;
        else cart.push({ id, quantity });
        saveCart();
    };

    const saveCart = () => {
        try {
            localStorage.setItem(KEY, JSON.stringify(cart));
        } catch {
            // Private windows may refuse storage; the cart then lasts for this page only.
        }
        emit('cart-count', { count: count() });
        renderPanel();
        renderCheckout();
    };

    let deliverTo = '';
    const sums = () => {
        const products = lines().reduce((sum, line) => sum + line.total, 0);
        const zone = shipping.find((item) => item.states.includes(deliverTo));
        const factor = 10 ** currency.decimals;
        const delivery = zone ? (zone.free_over && products >= zone.free_over * factor ? 0 : Math.round(zone.price * factor)) : null;
        return { products, delivery, total: products + (delivery ?? 0) };
    };
    const totals = () => {
        const { products, delivery, total } = sums();
        const text = delivery === null ? '<span class="muted">حسب المحافظة</span>' : delivery ? money(delivery) : 'مجاني';
        return `<div><dt>المنتجات</dt><dd>${money(products)}</dd></div><div><dt>التوصيل</dt><dd>${text}</dd></div><div class="sum"><dt>المجموع</dt><dd>${money(total)}</dd></div>`;
    };
    const smallLines = () => lines().map((line) => `<li><img src="${line.product.medium}" alt=""><div><strong>${escape(line.product.name)}</strong><span class="muted">${escape(line.options)}</span><span class="muted">الكمية ${line.quantity}</span></div><b>${money(line.total)}</b></li>`).join('');

    function renderPanel(problem = '') {
        const panel = $('.cart');
        if (!panel) return;
        if (!cart.length) {
            panel.innerHTML = `<div class="empty">${icons.cart}<h3>سلتك فارغة</h3><p>أضف منتجًا وسيظهر هنا.</p><a class="btn" href="${base}/shop">تصفّح المنتجات</a></div>`;
            return;
        }
        panel.innerHTML = `<p class="problem" role="alert">${problem}</p><ul class="lines">${lines().map((line) => {
            const name = escape(line.product.name);
            return `<li><img src="${line.product.medium}" alt=""><div><strong>${name}</strong><span class="muted">${escape(line.options)}</span><div class="line-row"><div class="stepper"><button type="button" data-line="${line.id}" data-to="${line.quantity - 1}" aria-label="إنقاص ${name}">${icons.minus}</button><output>${line.quantity}</output><button type="button" data-line="${line.id}" data-to="${line.quantity + 1}" aria-label="زيادة ${name}">${icons.plus}</button></div><b>${money(line.total)}</b></div></div><button type="button" class="icon-btn" data-line="${line.id}" data-to="0" aria-label="حذف ${name}">${icons.close}</button></li>`;
        }).join('')}</ul><footer><dl class="totals">${totals()}</dl><a class="btn btn-main" href="${base}/checkout">إتمام الطلب</a></footer>`;
    }

    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-line]');
        if (!button) return;
        const { line, to } = button.dataset;
        const problem = setQuantity(Number(line), Number(to));
        if (problem) renderPanel(problem);
        // The list was drawn again, so put keyboard users back where they were.
        $(`.cart [data-line="${line}"][aria-label="${button.getAttribute('aria-label')}"]`)?.focus();
    });

    /* ---------- Option picker and add button ---------- */

    const forms = new WeakMap();

    const stockWith = (product, values) => product.variants
        .filter((variant) => values.every((id) => variant.values.includes(id)))
        .reduce((sum, variant) => sum + variant.stock, 0);

    function setUpPurchase(form, product) {
        const state = { product, chosen: {}, quantity: 1, problem: '' };
        product.options.forEach((option) => {
            const available = option.values.find((value) => stockWith(product, [value.id]) > 0);
            const preselect = option.values.length === 1 || option.display === 'swatch';
            state.chosen[option.handle] = preselect ? (available ?? option.values[0]).id : null;
        });
        forms.set(form, state);
    }

    const chosenVariant = ({ product, chosen }) => {
        const values = Object.values(chosen);
        return values.includes(null) ? null : product.variants.find((variant) => values.every((id) => variant.values.includes(id)));
    };

    function renderPurchase(form) {
        const state = forms.get(form);
        const { product, chosen } = state;
        const variant = chosenVariant(state);
        const compare = variant ? variant.compare : product.compare;

        $('.price', form).innerHTML = `${!variant && product.varies ? '<small>من</small>' : ''}<strong>${money(variant?.price ?? product.price)}</strong>${compare ? `<del><span class="sr">السعر السابق</span>${money(compare)}</del>` : ''}`;

        const swatches = product.options.filter((option) => option.display === 'swatch').map((option) => chosen[option.handle]).filter(Boolean);
        $$('fieldset', form).forEach((fieldset, index) => {
            const option = product.options[index];
            const swatch = option.display === 'swatch';
            if (swatch) $('legend span', fieldset).textContent = option.values.find((value) => value.id === chosen[option.handle])?.name ?? '';
            $$('.pick', fieldset).forEach((button, position) => {
                const value = option.values[position];
                const inStock = stockWith(product, [...(swatch ? [] : swatches), value.id]) > 0;
                button.setAttribute('aria-pressed', String(chosen[option.handle] === value.id));
                button.classList.toggle('gone', !inStock);
                button.disabled = !inStock;
                button.title = value.name + (inStock ? '' : ' (نفد)');
            });
        });

        $('.low', form)?.remove();
        if (variant && variant.stock > 0 && variant.stock <= 3) {
            $('.problem', form).insertAdjacentHTML('beforebegin', `<p class="low">${variant.stock === 1 ? 'آخر واحد متوفر' : `المتوفر ${variant.stock} فقط`}</p>`);
        }
        $('.problem', form).textContent = state.problem;
        const output = $('.stepper output', form);
        if (output) output.textContent = state.quantity;
    }

    document.addEventListener('click', (event) => {
        const button = event.target.closest('.purchase .pick, .purchase .stepper button');
        const form = button?.closest('.purchase');
        const state = form && forms.get(form);
        if (!state) return;

        if (button.matches('.pick')) {
            const { product, chosen } = state;
            const fieldset = button.closest('fieldset');
            const option = product.options[$$('fieldset', form).indexOf(fieldset)];
            const id = option.values[$$('.pick', fieldset).indexOf(button)].id;
            chosen[option.handle] = id;
            // Keep other choices only while the combination still exists in stock.
            for (const other in chosen) {
                if (other !== option.handle && chosen[other] && stockWith(product, [id, chosen[other]]) < 1) chosen[other] = null;
            }
            state.problem = '';
            state.quantity = 1;
        } else {
            const step = button === button.parentNode.firstElementChild ? -1 : 1;
            state.quantity = Math.max(1, Math.min(chosenVariant(state)?.stock ?? 10, state.quantity + step));
        }
        renderPurchase(form);
    });

    function addToCart(form) {
        const state = forms.get(form);
        const missing = state.product.options.find((option) => !state.chosen[option.handle]);
        const variant = chosenVariant(state);
        state.problem = '';
        if (missing) state.problem = `اختر ${missing.label} أولًا.`;
        else if (!variant) state.problem = 'هذا الخيار غير متوفر.';
        else {
            const inCart = cart.find((line) => line.id === variant.id)?.quantity ?? 0;
            state.problem = setQuantity(variant.id, inCart + state.quantity) ?? '';
            if (!state.problem) {
                state.quantity = 1;
                emit('open-cart');
            }
        }
        renderPurchase(form);
    }

    /** The window reuses the form from the product's own page. */
    window.addEventListener('quick-buy', async ({ detail }) => {
        const dialog = $('.dialog.quick');
        const wait = $('.quick-wait', dialog);
        const product = productById(detail.id);
        const url = `${base}/p/${product.slug}`;
        $$(':scope > img, :scope > div:not(.quick-wait)', dialog).forEach((node) => node.remove());
        wait.style.display = 'flex';
        dialog.dataset.product = product.id;
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`${url} answered ${response.status}`);
            const form = $('.purchase', new DOMParser().parseFromString(await response.text(), 'text/html'));
            if (dialog.dataset.product !== String(product.id)) return; // another product was opened meanwhile
            const box = document.createElement('div');
            box.innerHTML = `<h2><a href="${url}">${escape(product.name)}</a></h2>`;
            box.append(document.importNode(form, true));
            const photo = Object.assign(new Image(), { src: product.large, alt: '' });
            setUpPurchase($('.purchase', box), product);
            dialog.append(photo, box);
            wait.style.display = 'none';
        } catch {
            location.href = url;
        }
    });

    /* ---------- Catalogue: filters, order, search and pages ---------- */

    const PER_PAGE = 12;
    const normalize = (text) => text.trim().toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');

    function setUpCatalog() {
        const toolbar = $('.toolbar');
        if (!toolbar) return;

        const root = toolbar.parentNode;
        const sort = $('.sort select', toolbar);
        const boxes = $$('.filters input[type=checkbox]', root);
        const query = new URLSearchParams(location.search);
        const picked = (query.get('f') ?? '').split(',').filter(Boolean).map(Number);
        const state = { search: query.get('q') ?? '', page: 1 };

        sort.value = ['price-asc', 'price-desc'].includes(query.get('sort')) ? query.get('sort') : 'new';
        boxes.forEach((box) => (box.checked = picked.includes(Number(box.value))));

        const matching = () => {
            const words = normalize(state.search).split(' ').filter(Boolean);
            const groups = $$('.filters fieldset', root).map((set) => $$('input:checked', set).map((box) => Number(box.value))).filter((group) => group.length);
            const found = products.filter((product) => {
                if (path === 'offers' && !product.offer) return false;
                if (path.startsWith('c/') && !product.categories[path.slice(2)]) return false;
                const text = normalize(`${product.name} ${Object.values(product.categories).join(' ')}`);
                if (!words.every((word) => text.includes(word))) return false;
                return !groups.length || product.variants.some((variant) => variant.stock > 0 && groups.every((group) => group.some((id) => variant.values.includes(id))));
            });
            const order = { 'price-asc': (a, b) => a.price - b.price, 'price-desc': (a, b) => b.price - a.price }[sort.value];
            return found.sort(order ?? ((a, b) => b.id - a.id));
        };

        const render = () => {
            const found = matching();
            const last = Math.max(1, Math.ceil(found.length / PER_PAGE));
            const chosen = boxes.filter((box) => box.checked);
            state.page = Math.min(state.page, last);

            $('p[aria-live]', toolbar).innerHTML = `${found.length} ${found.length > 2 && found.length < 11 ? 'منتجات' : 'منتج'}${state.search ? ` للبحث عن "${escape(state.search)}" <button type="button" class="link" data-catalog="search">إلغاء البحث</button>` : ''}`;

            const open = $('.btn.only-small', toolbar);
            if (open) open.innerHTML = `${icons.filter}تصفية ${chosen.length ? `(${chosen.length})` : ''}`;
            const show = $('.filters > .btn', root);
            if (show) {
                show.textContent = `عرض النتائج (${found.length})`;
                $('[data-catalog=clear]', root)?.remove();
                if (chosen.length) show.insertAdjacentHTML('beforebegin', '<button type="button" class="link" data-catalog="clear">مسح التصفية</button>');
            }

            const cards = found.slice((state.page - 1) * PER_PAGE, state.page * PER_PAGE).map((product) => `<div>${product.card}</div>`).join('');
            const pages = last > 1 ? `<nav class="pages" aria-label="الصفحات"><button type="button" class="round" data-catalog="prev" ${state.page === 1 ? 'disabled' : ''} aria-label="الصفحة السابقة">${icons.prev}</button><span>صفحة ${state.page} من ${last}</span><button type="button" class="round" data-catalog="next" ${state.page === last ? 'disabled' : ''} aria-label="الصفحة التالية">${icons.next}</button></nav>` : '';
            $('.results', root).innerHTML = found.length
                ? `<div class="grid">${cards}</div>${pages}`
                : `<div class="empty"><h2>ما لقينا منتجات بهذه المواصفات</h2><p>جرّب كلمة أبسط أو امسح التصفية.</p><a class="btn" href="${base}/shop">كل المنتجات</a></div>`;

            const address = new URLSearchParams();
            if (state.search) address.set('q', state.search);
            if (sort.value !== 'new') address.set('sort', sort.value);
            if (chosen.length) address.set('f', chosen.map((box) => box.value).join(','));
            history.replaceState(null, '', location.pathname + (address.size ? `?${address}` : ''));
        };

        root.addEventListener('change', () => {
            state.page = 1;
            render();
        });
        root.addEventListener('click', (event) => {
            const action = event.target.closest('[data-catalog]')?.dataset.catalog;
            if (!action) return;
            if (action === 'search') state.search = '';
            if (action === 'clear') boxes.forEach((box) => (box.checked = false));
            state.page = action === 'next' ? state.page + 1 : action === 'prev' ? state.page - 1 : 1;
            render();
            if (action === 'next' || action === 'prev') toolbar.scrollIntoView({ block: 'center' });
        });

        if (state.search) {
            document.title = document.title.replace(/^[^|]+/, 'نتائج البحث ');
            $$('.search input').forEach((input) => (input.value = state.search));
        }
        render();
    }

    /* ---------- Checkout ---------- */

    function renderCheckout() {
        const form = $('.checkout');
        if (!form) return;
        if (!cart.length) {
            form.outerHTML = `<div class="empty"><h2>سلتك فارغة</h2><a class="btn" href="${base}/shop">تصفّح المنتجات</a></div>`;
            return;
        }
        $('.lines', form).innerHTML = smallLines();
        $('.totals', form).innerHTML = totals();
    }

    const digits = (text) => text.replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)).replace(/\D/g, '');

    const problemWith = (id, value) => {
        if (!value) return 'هذا الحقل مطلوب.';
        if (id === 'name' && value.length < 3) return 'اكتب اسمك الكامل.';
        if (id === 'phone' && !new RegExp(phone.regex).test(value)) return `اكتب رقم موبايل صحيح، مثل ${phone.example}.`;
        if (id === 'address' && value.length < 5) return 'اكتب الشارع ورقم البناية.';
        return '';
    };

    function check(input) {
        if (input.id === 'phone') input.value = digits(input.value);
        const problem = problemWith(input.id, input.value.trim());
        $(`#${input.id}-error`)?.remove();
        input.toggleAttribute('aria-invalid', false);
        if (problem) {
            input.setAttribute('aria-invalid', 'true');
            input.closest('.field').insertAdjacentHTML('beforeend', `<p class="problem" id="${input.id}-error">${problem}</p>`);
        }
        return !problem;
    }

    function setUpCheckout() {
        const form = $('.checkout');
        if (!form) return;
        if (!cart.length) {
            location.replace(`${base}/shop`);
            return;
        }

        $('.btn-main', form).insertAdjacentHTML('afterend', '<p class="hint">نسخة عرض: لا يُرسل أي طلب، ولا تُحفظ بياناتك.</p>');
        const inputs = ['name', 'phone', 'state', 'city', 'address'].map((id) => $(`#${id}`, form));
        inputs.forEach((input) => input.addEventListener('change', () => {
            if (input.id === 'state') {
                deliverTo = input.value;
                renderPanel();
                renderCheckout();
            }
            if (input.id === 'state' || input.hasAttribute('aria-invalid')) check(input);
        }));

        const coupon = () => {
            $('.coupon + .problem', form)?.remove();
            if ($('#coupon').value.trim()) $('.coupon', form).insertAdjacentHTML('afterend', '<p class="problem">كود الخصم غير صحيح أو انتهت مدته.</p>');
        };
        $('.coupon button', form).addEventListener('click', coupon);
        $('#coupon', form).addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            coupon();
        });

        renderCheckout();
    }

    function placeOrder(form) {
        const wrong = ['name', 'phone', 'state', 'city', 'address'].map((id) => $(`#${id}`, form)).filter((input) => !check(input));
        if (wrong.length) {
            wrong[0].focus();
            return;
        }

        const { delivery, total } = sums();
        $('#main').innerHTML = `<div class="wrap page narrow thanks">
            <span class="tick">${icons.check}</span>
            <h1 class="page-title">استلمنا طلبك يا ${escape($('#name', form).value.trim().split(' ')[0])}</h1>
            <p>سنتصل بك على <bdi dir="ltr">${escape($('#phone', form).value)}</bdi> لتأكيد موعد التوصيل.</p>
            <p class="hint">نسخة عرض: هكذا يرى الزبون صفحة التأكيد. لم يُرسل أي طلب.</p>
            <div class="panel"><ul class="lines lines-small">${smallLines()}</ul><dl class="totals"><div><dt>التوصيل إلى ${escape(deliverTo)}</dt><dd>${delivery ? money(delivery) : 'مجاني'}</dd></div><div class="sum"><dt>تدفع عند الاستلام</dt><dd>${money(total)}</dd></div></dl></div>
            <a class="btn" href="${base}/">رجوع للمتجر</a>
        </div>`;
        cart = [];
        saveCart();
        scrollTo(0, 0);
    }

    /* ---------- Start ---------- */

    document.addEventListener('submit', (event) => {
        if (event.target.matches('.purchase')) {
            event.preventDefault();
            addToCart(event.target);
        } else if (event.target.matches('.checkout')) {
            event.preventDefault();
            placeOrder(event.target);
        }
    });

    const form = $('.product-info .purchase');
    if (form) setUpPurchase(form, products.find((product) => `p/${product.slug}` === path));

    setUpCatalog();
    setUpCheckout();
    renderPanel();
    document.addEventListener('alpine:initialized', () => emit('cart-count', { count: count() }));
    // Coming back with the browser's Back button can show a page drawn before the cart changed.
    window.addEventListener('pageshow', (event) => event.persisted && location.reload());
})();
