import { errorMessageFor, loginUser, registerUser, logoutUser, getAuthToken, authenticatedFetch, isRejectedResponse, requestPasswordReset, resetPassword, changePassword, deleteAccount, setup2FA, enable2FA, disable2FA, verify2FA, regenerateRecoveryCodes, isTwoFactorCode, requestMagicLink, verifyMagicLink, readTokenClaim, verifyEmail, resendVerification, fetchActiveSessions, revokeOtherSessions, revokeSpecificSession, clearTokens, checkUsernameAvailable, changeUsername } from './auth.js';
import { API_BASE } from './analytics.js';
import { closeAllDropdowns } from './navigation.js';
import { bindBackdropDismiss, closeModal, openModal } from './modal.js';
import { confirmAction } from './confirm-dialog.js';
import { copyText, escapeHTML, showToast } from './utils.js';

/* What a registration says, whether or not the address already had an
   account. The server gives both the same answer on purpose, so the page
   cannot tell them apart either - and must not claim an account was made. */
export const REGISTER_SENT_MESSAGE =
    'Check your inbox. A new address gets a confirmation link; one that '
    + 'already has an account gets a sign-in reminder instead.';

const TWO_FACTOR_CODE_HINT = 'Enter the 6-digit code from your authenticator, or a recovery code.';

/* A mailed link's token, once. Links carry it in the URL fragment, which the
   inline pre-boot script in index.html lifts into `window.__rjAuthLink` before
   any module runs - so it never reaches the server's access log, the service
   worker's cache, or analytics' page_path, which records the hash. The query
   string is the fallback for links mailed before that change: a verification
   link lives 24 hours. Returns `{ reset_token?, verify_token?, magic_token? }`. */
export function takeAuthLinkTokens() {
    const tokens = {};
    const handed = window.__rjAuthLink;
    delete window.__rjAuthLink;
    if (handed && typeof handed.token === 'string' && handed.token) {
        tokens[handed.kind] = handed.token;
    }
    const urlParams = new URLSearchParams(window.location.search);
    for (const kind of ['reset_token', 'verify_token', 'magic_token']) {
        const fromQuery = urlParams.get(kind);
        if (!tokens[kind] && fromQuery) tokens[kind] = fromQuery;
    }
    return tokens;
}

/* --- Submit readiness ---------------------------------------------------
   Four forms used to set `submitBtn.disabled` from a live validity check. A
   disabled button is not focusable and announces nothing, so a keyboard or
   screen-reader user tabbed past it and found the form had no way forward and
   no statement of why. The contact form in this same codebase takes the
   opposite approach: stay enabled, report on attempt. These two helpers make
   that the rule here as well - readiness is recorded on the element, and the
   submit handler turns "not ready" into a message in the form's existing
   role="alert" node plus focus on the field to fix. */
function setSubmitReadiness(btn, ready, reason) {
    if (!btn) return;
    btn.dataset.ready = String(ready);
    btn.dataset.blockedReason = ready ? '' : reason;
    // Announced, not enforced: the button stays operable.
    btn.setAttribute('aria-disabled', String(!ready));
}

function blockedBeforeSubmit(btn, errorEl, focusTarget) {
    if (!btn || btn.dataset.ready !== 'false') return false;
    if (errorEl) errorEl.textContent = btn.dataset.blockedReason || 'Fill in every field.';
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();
    return true;
}

// Fields that carry no visitor input: tokens the module fills itself, and buttons.
const NON_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

/**
 * True when a field the visitor can see holds something they typed or toggled.
 *
 * "Visible" is structural, not layout: only the active tab panel shows, and a
 * `[hidden]` / `.hidden` ancestor takes a field out too. Layout APIs would
 * work in a browser but report nothing in jsdom. Defaults compare against the
 * markup, so a field cleared by `form.reset()` counts as clean again.
 */
function authFormIsDirty(modal) {
    if (!modal) return false;
    return Array.from(modal.querySelectorAll('input, textarea')).some((field) => {
        if (NON_INPUT_TYPES.has(field.type)) return false;
        if (field.closest('[hidden], .hidden, .auth-tab-content:not(.active)')) return false;
        if (field.type === 'checkbox' || field.type === 'radio') {
            return field.checked !== field.defaultChecked;
        }
        return field.value !== field.defaultValue;
    });
}

export async function initAuthUI() {
    const modal = document.getElementById('auth-modal');
    const closeBtn = document.getElementById('auth-modal-close');
    const tabs = document.querySelectorAll('.auth-tab');
    const tabContents = document.querySelectorAll('.auth-tab-content');

    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');
    const forgotForm = document.getElementById('forgot-form');
    const loginError = document.getElementById('login-error');
    const registerError = document.getElementById('register-error');
    const registerSuccess = document.getElementById('register-success');
    const forgotError = document.getElementById('forgot-error');
    const forgotSuccess = document.getElementById('forgot-success');

    const forgotTrigger = document.getElementById('forgot-password-trigger');
    const backToLoginTrigger = document.getElementById('back-to-login-trigger');
    const modalTabs = document.querySelector('.auth-modal-tabs');

    const registerPasswordInput = document.getElementById('register-password');
    const registerConfirmPasswordInput = document.getElementById('register-confirm-password');
    const registerSubmitBtn = document.getElementById('register-submit-btn');
    const confirmMatchText = document.getElementById('confirm-match-text');

    const reqLength = document.getElementById('req-length');
    const reqUpper = document.getElementById('req-upper');
    const reqNumber = document.getElementById('req-number');
    const reqSpecial = document.getElementById('req-special');

    const pwStrengthBar = document.getElementById('pw-strength-bar');
    const pwStrengthText = document.getElementById('pw-strength-text');

    const changePasswordForm = document.getElementById('change-password-form');
    const changeCurrentPasswordInput = document.getElementById('change-current-password');
    const changeNewPasswordInput = document.getElementById('change-new-password');
    const changeConfirmPasswordInput = document.getElementById('change-confirm-password');
    const changePwSubmitBtn = document.getElementById('change-pw-submit-btn');
    const changeConfirmMatchText = document.getElementById('change-confirm-match-text');
    const changePwError = document.getElementById('change-pw-error');
    const changePwSuccess = document.getElementById('change-pw-success');

    const changeReqLength = document.getElementById('change-req-length');
    const changeReqUpper = document.getElementById('change-req-upper');
    const changeReqNumber = document.getElementById('change-req-number');
    const changeReqSpecial = document.getElementById('change-req-special');

    const changePwStrengthBar = document.getElementById('change-pw-strength-bar');
    const changePwStrengthText = document.getElementById('change-pw-strength-text');

    // Helper to reset password visibility state
    function resetPasswordVisibility() {
        const toggleBtns = document.querySelectorAll('.password-toggle-btn');
        toggleBtns.forEach(btn => {
            const targetId = btn.getAttribute('data-toggle-target');
            const input = document.getElementById(targetId);
            if (input && input.type === 'text') {
                input.type = 'password';
                const icon = btn.querySelector('i');
                if (icon) {
                    icon.className = 'fas fa-eye';
                }
                btn.setAttribute('aria-label', 'Show password');
            }
        });
    }


    // The auth modal is a real dialog and now behaves like one. modal.js already
    // implements the focus trap, Escape, reference-counted scroll lock and focus
    // restore used by the image and project dialogs; this routes the auth modal
    // through the same code instead of toggling a class.
    //
    // `hidden` takes the dialog out of rendering (display: none); `active` is
    // what modal.js keys its own state on, and what plays the entrance
    // keyframes in auth-modal.css. Both are needed, and `hidden` has to come off
    // before openModal runs or there is nothing focusable to move focus to.
    const TAB_TITLE_IDS = {
        login: 'auth-modal-title',
        register: 'auth-title-register',
        forgot: 'auth-title-forgot',
        'reset-password': 'auth-title-reset-password',
        'change-password': 'auth-title-change-password',
        'magic-link': 'auth-title-magic-link',
        '2fa-verify': 'auth-title-2fa-verify',
        '2fa-setup': 'auth-title-2fa-setup',
        '2fa-manage': 'auth-title-2fa-manage',
        sessions: 'auth-title-sessions',
        'delete-account': 'auth-title-delete-account',
        username: 'auth-title-username',
    };

    function firstFieldOf(tabId) {
        const panel = document.getElementById(`auth-tab-${tabId}`);
        return panel?.querySelector('input:not([type="hidden"]):not([disabled]), textarea, select') || null;
    }

    function openAuthModal(tabId) {
        modal.classList.remove('hidden');
        // Cleared explicitly: a swipe-dismiss used to leave aria-hidden="true"
        // behind, and nothing removed it, so every later open was invisible to
        // screen readers.
        modal.removeAttribute('aria-hidden');
        switchTab(tabId);
        // The `hidden` bookkeeping hangs off onClose rather than living only in
        // closeAuthModal, because modal.js closes this dialog itself on Escape
        // and on swipe-dismiss. Without the hook those paths released the scroll
        // lock but left the overlay on screen.
        openModal(modal, {
            initialFocus: firstFieldOf(tabId),
            requestClose: requestAuthClose,
            onClose: () => {
                modal.classList.add('hidden');
                resetPasswordVisibility();
                clearRecoveryCodes();
                // renderAuthUI rebuilds #nav-auth-container with innerHTML, so
                // the button that opened the dialog may no longer be in the
                // document. modal.js would then focus a detached node and
                // focus would land on <body>.
                requestAnimationFrame(() => {
                    if (document.activeElement && document.activeElement !== document.body) return;
                    const fallback = document.getElementById('nav-login-btn')
                        || document.getElementById('nav-user-btn');
                    fallback?.focus();
                });
            },
        });
    }

    function closeAuthModal() {
        // closeModal fires the onClose above, which restores `hidden`.
        closeModal(modal);
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('active');
            modal.setAttribute('aria-hidden', 'true');
        }
    }

    // Escape, swipe-dismiss and the close button. While a fresh set of
    // recovery codes is on screen they ask first: the codes are shown once,
    // and one stray Escape used to wipe them (weekly audit 20261122-C2).
    // Cancel keeps the codes and returns focus to where it was.
    async function requestAuthClose() {
        if (recoveryCodes) {
            const ok = await confirmAction({
                title: 'Close without saving your codes?',
                body: 'You haven\'t confirmed you saved these recovery codes. They are shown only once; after closing, a new set needs your password and an authenticator code.',
                confirmLabel: 'Close anyway',
                cancelLabel: 'Keep them open',
            });
            if (!ok) return;
        }
        closeAuthModal();
    }

    // Show modal via custom event
    window.addEventListener('request-login-modal', () => {
        openAuthModal('login');
    });

    window.addEventListener('request-change-password-modal', () => {
        openAuthModal('change-password');
    });

    window.addEventListener('request-change-username-modal', () => {
        openAuthModal('username');
    });

    window.addEventListener('request-delete-account-modal', () => {
        openAuthModal('delete-account');
    });

    /**
     * Drops the enrolment secret out of the DOM.
     *
     * The QR and the secret string are the TOTP secret in two renderings, and
     * nothing used to remove them: one successful enrolment left both sitting
     * in the document for the rest of the page's life, and re-opening the panel
     * showed a stale, already-consumed QR next to whatever error had just come
     * back. `removeAttribute` rather than `src = ''` because an empty `src`
     * resolves to the document URL and makes the browser re-fetch index.html as
     * an image.
     */
    function clearTwoFactorEnrolment() {
        const container = document.getElementById('2fa-setup-container');
        const qrImg = document.getElementById('2fa-qr-img');
        const secretText = document.getElementById('2fa-secret-text');
        if (container) container.hidden = true;
        if (qrImg) qrImg.removeAttribute('src');
        if (secretText) secretText.textContent = '';
    }

    /* Recovery codes are shown once: after 2FA is turned on, and after a
       regenerate. `#2fa-codes` (index.html) is one box moved to whichever
       panel asked. "I've saved these", closing the dialog and switching panels
       all empty the live array and the list, so no path leaves the codes in
       the DOM or in memory. textContent only. */
    const codesBox = document.getElementById('2fa-codes');
    const codesList = document.getElementById('2fa-codes-list');
    const codesStatus = document.getElementById('2fa-codes-status');
    let recoveryCodes = null;
    let recoveryAnchor = null;
    let recoveryDone = null;

    function clearRecoveryCodes() {
        if (recoveryCodes) recoveryCodes.length = 0;
        recoveryCodes = recoveryDone = null;
        if (codesBox) codesBox.hidden = true;
        codesList?.replaceChildren();
        if (codesStatus) codesStatus.textContent = '';
        if (recoveryAnchor) recoveryAnchor.hidden = false;
        recoveryAnchor = null;
    }

    /* Swaps `anchor` for the code list until dismissed, then calls `onDone`. */
    function showRecoveryCodes(anchor, codes, onDone) {
        clearRecoveryCodes();
        for (const code of codes) {
            const item = document.createElement('li');
            item.append(document.createElement('code'));
            item.firstChild.textContent = code;
            codesList.append(item);
        }
        recoveryCodes = codes;
        recoveryAnchor = anchor;
        recoveryDone = onDone;
        anchor.hidden = true;
        anchor.after(codesBox);
        codesBox.hidden = false;
        document.getElementById('2fa-codes-title').focus();
    }

    const codesText = () => `rjasti.com recovery codes. Each works once.\n\n${recoveryCodes.join('\n')}\n`;
    document.getElementById('2fa-codes-copy')?.addEventListener('click', () => {
        Promise.resolve().then(() => copyText(codesText())).then(
            () => { codesStatus.textContent = 'Copied.'; },
            () => { codesStatus.textContent = 'Couldn\'t copy. Download them or write them down.'; },
        );
    });
    document.getElementById('2fa-codes-download')?.addEventListener('click', () => {
        const url = URL.createObjectURL(new Blob([codesText()], { type: 'text/plain' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'rjasti-recovery-codes.txt';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    });
    document.getElementById('2fa-codes-done')?.addEventListener('click', () => {
        const done = recoveryDone;
        clearRecoveryCodes();
        done?.();
    });

    window.addEventListener('request-2fa-setup-modal', async () => {
        clearTwoFactorEnrolment();
        openAuthModal('2fa-setup');
        try {
            const data = await setup2FA();
            const container = document.getElementById('2fa-setup-container');
            const qrImg = document.getElementById('2fa-qr-img');
            const secretText = document.getElementById('2fa-secret-text');
            if (qrImg) qrImg.src = data.qr_code;
            if (secretText) secretText.textContent = data.secret;
            if (container) container.hidden = false;
        } catch (e) {
            const errEl = document.getElementById('2fa-enable-error');
            if (errEl) errEl.textContent = errorMessageFor(e, 'Couldn\'t start 2FA setup. Try again.');
        }
    });

    // An enrolled account has nothing to enrol. This used to route here anyway,
    // and the server's (correct) refusal to re-issue a live secret was rendered
    // as a bare error over an empty QR frame, telling the user to disable a
    // second factor through a control that did not exist.
    window.addEventListener('request-2fa-manage-modal', () => {
        openAuthModal('2fa-manage');
    });

    window.addEventListener('request-sessions-modal', async () => {
        openAuthModal('sessions');
        await loadActiveSessionsUI();
    });

    // Close modal (asks first over unsaved recovery codes)
    if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            requestAuthClose();
        });
    }

    // Close on the delegated close button, or on the backdrop. A backdrop
    // click is the cheapest way to lose a half-typed form, so it is ignored
    // while one holds input; Escape and the close button are deliberate and
    // still close regardless - except over unsaved recovery codes, where they
    // ask first (requestAuthClose) and the backdrop does nothing.
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target.closest('#auth-modal-close, .auth-modal-close')) {
                e.preventDefault();
                requestAuthClose();
            }
        });
        bindBackdropDismiss(modal, closeAuthModal, { shouldDismiss: () => !recoveryCodes && !authFormIsDirty(modal) });
    }

    // Tab switching
    const hiddenTabIds = ['forgot', 'change-password', 'reset-password', 'delete-account', 'magic-link', '2fa-verify', '2fa-setup', '2fa-manage', 'sessions', 'username'];
    function switchTab(tabId) {
        resetPasswordVisibility();
        tabs.forEach(t => t.classList.remove('active'));
        tabContents.forEach(c => c.classList.remove('active'));

        if (hiddenTabIds.includes(tabId)) {
            if (modalTabs) modalTabs.classList.add('hidden');
            const targetTab = document.getElementById(`auth-tab-${tabId}`);
            if (targetTab) targetTab.classList.add('active');
        } else {
            if (modalTabs) modalTabs.classList.remove('hidden');
            const targetTab = document.querySelector(`.auth-tab[data-tab="${tabId}"]`);
            if (targetTab) targetTab.classList.add('active');
            const targetContent = document.getElementById(`auth-tab-${tabId}`);
            if (targetContent) targetContent.classList.add('active');
        }

        // Roving tabindex + selection state for the two real tabs. Without this
        // they were styled buttons with no announced state.
        tabs.forEach((tab) => {
            const selected = tab.dataset.tab === tabId;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
        });

        // Name the dialog after the panel actually showing. aria-labelledby was
        // pinned to the login heading, which is hidden on the other nine views,
        // leaving the dialog effectively unnamed.
        const titleId = TAB_TITLE_IDS[tabId];
        if (titleId && document.getElementById(titleId)) {
            modal.setAttribute('aria-labelledby', titleId);
        }

        loginError.textContent = '';
        registerError.textContent = '';
        if (forgotError) forgotError.textContent = '';
        if (forgotSuccess) {
            forgotSuccess.textContent = '';
            forgotSuccess.style.display = 'none';
        }
        const fieldsToClear = ['change-pw-error', 'reset-pw-error', 'delete-account-error', 'magic-link-error', '2fa-verify-error', '2fa-enable-error', '2fa-disable-error', '2fa-regen-error', 'sessions-error'];
        fieldsToClear.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = '';
        });
        document.getElementById('register-resend-verification')?.remove();
        // Leaving the setup panel drops the secret with it. The enrolment
        // handler re-populates on its way in.
        if (tabId !== '2fa-setup') clearTwoFactorEnrolment();
        clearRecoveryCodes();
        const successToHide = ['register-success', 'change-pw-success', 'reset-pw-success', 'delete-account-success', 'magic-link-success', '2fa-enable-success', '2fa-disable-success'];
        successToHide.forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.textContent = ''; el.style.display = 'none'; }
        });

        // Move focus into the panel that just appeared.
        //
        // `.auth-tab-content` is display:none when inactive, so the switch
        // hides whatever had focus - the "Forgot password?" link, the "Back to
        // login" link, a Next button - and the browser drops focus to <body>.
        // Inside a dialog that traps Tab, that left a keyboard user at the top
        // of the ring with nothing announced.
        //
        // Guarded on `active` so this only covers transitions WITHIN an open
        // dialog: on the way in, openAuthModal calls switchTab before
        // openModal, and openModal's own initialFocus does this job.
        if (modal.classList.contains('active')) {
            const panel = document.getElementById(`auth-tab-${tabId}`);
            let target = firstFieldOf(tabId);
            if (!target && panel) {
                // Panels with no input at all - 2FA manage, active sessions.
                // The heading names the view, so it is the useful landing spot.
                target = panel.querySelector('h3') || panel;
                target.setAttribute('tabindex', '-1');
            }
            if (target && typeof target.focus === 'function') target.focus();
        }
    }

    tabs.forEach(tab => {
        tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    if (modalTabs) {
        modalTabs.addEventListener('keydown', (event) => {
            const order = Array.from(tabs);
            const current = order.indexOf(document.activeElement);
            if (current === -1) return;
            let next = null;
            if (event.key === 'ArrowRight') next = (current + 1) % order.length;
            else if (event.key === 'ArrowLeft') next = (current - 1 + order.length) % order.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = order.length - 1;
            if (next === null) return;
            event.preventDefault();
            switchTab(order[next].dataset.tab);
            order[next].focus();
        });
    }

    if (forgotTrigger) {
        forgotTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            switchTab('forgot');
        });
    }

    if (backToLoginTrigger) {
        backToLoginTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            switchTab('login');
        });
    }

    // Setup Password Visibility Toggle
    const passwordToggleBtns = document.querySelectorAll('.password-toggle-btn');
    passwordToggleBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-toggle-target');
            const input = document.getElementById(targetId);
            if (!input) return;

            const isPassword = input.type === 'password';
            input.type = isPassword ? 'text' : 'password';

            // Toggle eye icon class
            const icon = btn.querySelector('i');
            if (icon) {
                icon.className = isPassword ? 'fas fa-eye-slash' : 'fas fa-eye';
            }

            // Update screen reader accessibility attributes
            btn.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
        });
    });

    // Real-time Password Validation for Registration
    function updatePasswordValidation() {
        if (!registerPasswordInput) return;

        const val = registerPasswordInput.value;
        const confirmVal = registerConfirmPasswordInput ? registerConfirmPasswordInput.value : '';

        // 1. Check criteria
        const hasLength = val.length >= 8;
        const hasUpper = /[A-Z]/.test(val);
        const hasNumber = /[0-9]/.test(val);
        const hasSpecial = /[^A-Za-z0-9]/.test(val);

        // Update Checklist UI
        function toggleCheckItem(el, isValid) {
            if (!el) return;
            const icon = el.querySelector('i');
            el.className = isValid ? 'checklist-item valid' : 'checklist-item';
            if (icon) icon.className = isValid ? 'fas fa-check-circle' : 'far fa-circle';
        }

        toggleCheckItem(reqLength, hasLength);
        toggleCheckItem(reqUpper, hasUpper);
        toggleCheckItem(reqNumber, hasNumber);
        toggleCheckItem(reqSpecial, hasSpecial);

        // 2. Strength Calculation
        let score = 0;
        if (val.length > 0) {
            if (hasLength) score++;
            if (hasUpper) score++;
            if (hasNumber) score++;
            if (hasSpecial) score++;
        }

        if (pwStrengthBar && pwStrengthText) {
            pwStrengthBar.className = 'password-strength-meter';
            pwStrengthText.className = 'password-strength-text';
            if (val.length === 0) {
                pwStrengthText.textContent = '';
            } else {
                if (score <= 2) {
                    pwStrengthBar.classList.add('weak');
                    pwStrengthText.classList.add('weak');
                    pwStrengthText.textContent = 'Strength: Weak';
                } else if (score === 3) {
                    pwStrengthBar.classList.add('medium');
                    pwStrengthText.classList.add('medium');
                    pwStrengthText.textContent = 'Strength: Medium';
                } else if (score === 4) {
                    pwStrengthBar.classList.add('strong');
                    pwStrengthText.classList.add('strong');
                    pwStrengthText.textContent = 'Strength: Strong';
                }
            }
        }

        // 3. Confirm Password equality
        let matches = false;
        if (registerConfirmPasswordInput && confirmMatchText) {
            if (confirmVal.length === 0) {
                confirmMatchText.textContent = '';
                confirmMatchText.className = 'confirm-password-match-text';
            } else if (val === confirmVal) {
                confirmMatchText.textContent = 'Passwords match';
                confirmMatchText.className = 'confirm-password-match-text valid';
                matches = true;
            } else {
                confirmMatchText.textContent = 'Passwords do not match';
                confirmMatchText.className = 'confirm-password-match-text invalid';
            }
        } else {
            matches = val === confirmVal;
        }

        // 4. Submit readiness - recorded, not enforced by disabling.
        const allCriteriaMet = hasLength && hasUpper && hasNumber && hasSpecial;
        setSubmitReadiness(
            registerSubmitBtn,
            allCriteriaMet && matches,
            !allCriteriaMet
                ? 'Your password needs at least 8 characters, an uppercase letter, a number and a symbol.'
                : 'The two passwords do not match.'
        );
    }

    if (registerPasswordInput) {
        registerPasswordInput.addEventListener('input', updatePasswordValidation);
    }
    if (registerConfirmPasswordInput) {
        registerConfirmPasswordInput.addEventListener('input', updatePasswordValidation);
    }
    // Seeded once so readiness is never merely "unset". The four forms are
    // `required` throughout, which stops an entirely empty submit, but the
    // cross-field rules - complexity, "passwords match", the typed DELETE -
    // only ran on `input`, so a browser autofill that fires no input event
    // would have left the guard with nothing to check.
    updatePasswordValidation();


    // Handle Login
    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const identifier = (document.getElementById('login-email')?.value || '').trim();
        const password = document.getElementById('login-password')?.value || '';
        const btn = loginForm.querySelector('button[type="submit"]');
        const originalText = btn.innerHTML;

        try {
            btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Loading...';
            btn.disabled = true;
            loginError.textContent = '';
            document.getElementById('login-resend-verification')?.remove();

            const res = await loginUser(identifier, password);

            if (res && res.requires_2fa) {
                const preInput = document.getElementById('2fa-pre-auth-token-input');
                if (preInput) preInput.value = res.pre_auth_token;
                switchTab('2fa-verify');
                return;
            }

            // Success. The dialog just vanishes and the only other signal is
            // the nav icon swapping - small, in the header, easy to miss on a
            // phone, and announced to nobody.
            loginForm.reset();
            closeAuthModal();
            showToast('Signed in.', 'success');
            window.dispatchEvent(new Event('auth-changed'));

        } catch (err) {
            loginError.textContent = errorMessageFor(err, "Couldn't sign you in. Try again.");
            // An unconfirmed address is a state the visitor can do something
            // about. Telling them why without offering the fix is how a
            // verification flow becomes a dead end.
            if (err.needsEmailVerification && identifier.includes('@')) {
                offerVerificationResend(identifier);
            }
        } finally {
            btn.innerHTML = originalText;
            btn.disabled = false;
        }
    });

    /* The resend affordance, appended under the login error. Built fresh each
       time and removed on the next attempt, so a stale one never lingers after
       a different failure. */
    function offerVerificationResend(email, anchor = loginError, id = 'login-resend-verification') {
        document.getElementById(id)?.remove();

        const wrap = document.createElement('p');
        wrap.id = id;
        wrap.className = 'auth-inline-action';

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'auth-link-btn';
        button.textContent = 'Send me a new confirmation link';
        button.addEventListener('click', async () => {
            button.disabled = true;
            const original = button.textContent;
            button.textContent = 'Sending…';
            try {
                await resendVerification(email);
            } catch {
                // The endpoint answers identically whatever the address, so
                // there is nothing a failure here could usefully disclose.
            }
            // Same message on success and failure, matching the endpoint's own
            // refusal to say whether the address exists.
            wrap.replaceChildren(
                document.createTextNode('If that address needs confirming, a new link is on its way.')
            );
            button.textContent = original;
        });

        wrap.appendChild(button);
        anchor.insertAdjacentElement('afterend', wrap);
    }

    const magicLinkTrigger = document.getElementById('magic-link-trigger');
    const magicBackToLoginTrigger = document.getElementById('magic-back-to-login-trigger');
    if (magicLinkTrigger) {
        magicLinkTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            switchTab('magic-link');
        });
    }
    const twoFactorBackToLoginTrigger = document.getElementById('2fa-back-to-login-trigger');
    if (twoFactorBackToLoginTrigger) {
        twoFactorBackToLoginTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            // The pre-auth token dies with the attempt, so abandoning the
            // challenge has to clear it rather than leave a spent one behind.
            const preInput = document.getElementById('2fa-pre-auth-token-input');
            if (preInput) preInput.value = '';
            switchTab('login');
        });
    }
    if (magicBackToLoginTrigger) {
        magicBackToLoginTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            switchTab('login');
        });
    }

    const magicLinkForm = document.getElementById('magic-link-form');
    if (magicLinkForm) {
        magicLinkForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = (document.getElementById('magic-link-email')?.value || '').trim();
            const btn = magicLinkForm.querySelector('button[type="submit"]');
            const originalText = btn.innerHTML;
            const magicError = document.getElementById('magic-link-error');
            const magicSuccess = document.getElementById('magic-link-success');

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Sending…';
                btn.disabled = true;
                if (magicError) magicError.textContent = '';
                if (magicSuccess) { magicSuccess.textContent = ''; magicSuccess.style.display = 'none'; }

                await requestMagicLink(email);

                if (magicSuccess) {
                    magicSuccess.textContent = 'If that email has an account, a sign-in link is on its way.';
                    magicSuccess.style.display = 'block';
                }
                magicLinkForm.reset();
            } catch (err) {
                if (magicError) magicError.textContent = errorMessageFor(err, 'Couldn\'t send the sign-in link. Try again.');
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    const twoFactorVerifyForm = document.getElementById('2fa-verify-form');
    if (twoFactorVerifyForm) {
        twoFactorVerifyForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const preAuthToken = document.getElementById('2fa-pre-auth-token-input').value;
            const codeInput = document.getElementById('2fa-verify-code');
            const code = codeInput.value.trim();
            const btn = twoFactorVerifyForm.querySelector('button[type="submit"]');
            const originalText = btn.innerHTML;
            const verifyError = document.getElementById('2fa-verify-error');
            // Checked here, not by the server: a submit spends the pre-auth token.
            const valid = isTwoFactorCode(code);
            codeInput.setAttribute('aria-invalid', String(!valid));
            if (!valid) {
                if (verifyError) verifyError.textContent = TWO_FACTOR_CODE_HINT;
                codeInput.focus();
                return;
            }

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Verifying...';
                btn.disabled = true;
                if (verifyError) verifyError.textContent = '';

                await verify2FA(preAuthToken, code);

                twoFactorVerifyForm.reset();
                closeAuthModal();
                showToast('Signed in.', 'success');
                window.dispatchEvent(new Event('auth-changed'));
            } catch (err) {
                // Every failure here is terminal, not just the expired one. The
                // server burns the single-use pre-auth token *before* it checks
                // the code, so the token in this form is already spent whatever
                // went wrong. Leaving the user on the panel to retype only got
                // them "This sign-in attempt has expired" on the second submit,
                // with no way back to the login form. Send them back to start
                // over instead, and take the dead token with us.
                const preInput = document.getElementById('2fa-pre-auth-token-input');
                if (preInput) preInput.value = '';
                twoFactorVerifyForm.reset();
                switchTab('login');
                if (loginError) {
                    loginError.textContent =
                        `${errorMessageFor(err, 'Invalid 2FA code.')} Sign in again.`;
                }
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    const twoFactorEnableForm = document.getElementById('2fa-enable-form');
    if (twoFactorEnableForm) {
        twoFactorEnableForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPassword = document.getElementById('2fa-enable-password').value;
            const code = document.getElementById('2fa-enable-code').value;
            const btn = twoFactorEnableForm.querySelector('button[type="submit"]');
            const originalText = btn.innerHTML;
            const enableError = document.getElementById('2fa-enable-error');
            const enableSuccess = document.getElementById('2fa-enable-success');

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Enabling...';
                btn.disabled = true;
                if (enableError) enableError.textContent = '';
                if (enableSuccess) { enableSuccess.textContent = ''; enableSuccess.style.display = 'none'; }

                const result = await enable2FA(currentPassword, code);
                const codes = result?.recovery_codes;
                if (Array.isArray(codes) && codes.length) {
                    // The secret is spent; the codes take its place, once.
                    // Closing waits for "I've saved these", not a timer.
                    twoFactorEnableForm.reset();
                    clearTwoFactorEnrolment();
                    showToast('Two-factor authentication is on.', 'success');
                    window.dispatchEvent(new Event('auth-changed'));
                    showRecoveryCodes(twoFactorEnableForm, codes, closeAuthModal);
                    return;
                }

                if (enableSuccess) {
                    enableSuccess.textContent = 'Two-factor authentication is on.';
                    enableSuccess.style.display = 'block';
                }
                twoFactorEnableForm.reset();
                setTimeout(() => {
                    closeAuthModal();
                    window.dispatchEvent(new Event('auth-changed'));
                }, 1500);
            } catch (err) {
                if (enableError) enableError.textContent = errorMessageFor(err, 'Couldn\'t turn on 2FA. Try again.');
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Disable 2FA. The endpoint and the `disable2FA` client have both existed
    // since 2FA shipped; nothing ever called them, so the only way off a second
    // factor was a database edit - and the error the server returns when you
    // re-enrol tells you to disable it first.
    const twoFactorDisableForm = document.getElementById('2fa-disable-form');
    const twoFactorDisablePassword = document.getElementById('2fa-disable-password');
    const twoFactorDisableCode = document.getElementById('2fa-disable-code');
    const twoFactorDisableSubmitBtn = document.getElementById('2fa-disable-submit-btn');
    const twoFactorDisableError = document.getElementById('2fa-disable-error');
    const twoFactorDisableSuccess = document.getElementById('2fa-disable-success');

    function updateTwoFactorDisableValidation() {
        if (!twoFactorDisablePassword || !twoFactorDisableCode || !twoFactorDisableSubmitBtn) return;
        const hasPw = twoFactorDisablePassword.value.length > 0;
        const codeReady = isTwoFactorCode(twoFactorDisableCode.value);
        setSubmitReadiness(
            twoFactorDisableSubmitBtn,
            hasPw && codeReady,
            !hasPw ? 'Enter your current password.' : TWO_FACTOR_CODE_HINT
        );
    }

    if (twoFactorDisablePassword) twoFactorDisablePassword.addEventListener('input', updateTwoFactorDisableValidation);
    if (twoFactorDisableCode) twoFactorDisableCode.addEventListener('input', updateTwoFactorDisableValidation);
    updateTwoFactorDisableValidation();

    if (twoFactorDisableForm) {
        twoFactorDisableForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPassword = twoFactorDisablePassword.value;
            const code = twoFactorDisableCode.value.trim();
            const btn = twoFactorDisableForm.querySelector('button[type="submit"]');
            twoFactorDisableCode.setAttribute('aria-invalid', String(!isTwoFactorCode(code)));
            if (blockedBeforeSubmit(btn, twoFactorDisableError,
                currentPassword ? twoFactorDisableCode : twoFactorDisablePassword)) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Disabling...';
                btn.disabled = true;
                if (twoFactorDisableError) twoFactorDisableError.textContent = '';
                if (twoFactorDisableSuccess) {
                    twoFactorDisableSuccess.textContent = '';
                    twoFactorDisableSuccess.style.display = 'none';
                }

                await disable2FA(currentPassword, code);

                twoFactorDisableForm.reset();
                updateTwoFactorDisableValidation();
                closeAuthModal();
                showToast('Two-factor authentication is off.', 'success');
                window.dispatchEvent(new Event('auth-changed'));
            } catch (err) {
                if (twoFactorDisableError) {
                    twoFactorDisableError.textContent = errorMessageFor(err, 'Couldn\'t turn off 2FA. Try again.');
                }
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Regenerate recovery codes (manage panel, so 2FA is on). Password plus a
    // 6-digit authenticator code only: a recovery code cannot mint new ones.
    const regenWrap = document.getElementById('2fa-regen');
    const regenToggle = document.getElementById('2fa-regen-toggle');
    const regenForm = document.getElementById('2fa-regen-form');
    if (regenWrap && regenToggle && regenForm) {
        regenToggle.addEventListener('click', () => {
            const open = regenForm.hidden;
            regenForm.hidden = !open;
            regenToggle.setAttribute('aria-expanded', String(open));
            if (open) document.getElementById('2fa-regen-password')?.focus();
        });
        regenForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const password = document.getElementById('2fa-regen-password');
            const codeInput = document.getElementById('2fa-regen-code');
            const regenError = document.getElementById('2fa-regen-error');
            const code = codeInput.value.trim();
            const bad = !password.value ? password : (/^\d{6}$/.test(code) ? null : codeInput);
            codeInput.setAttribute('aria-invalid', String(bad === codeInput));
            if (bad) {
                regenError.textContent = bad === password
                    ? 'Enter your current password.'
                    : 'Enter the 6-digit code from your authenticator.';
                bad.focus();
                return;
            }
            const btn = regenForm.querySelector('button[type="submit"]');
            btn.disabled = true;
            regenError.textContent = '';
            try {
                const codes = (await regenerateRecoveryCodes(password.value, code))?.recovery_codes;
                if (!Array.isArray(codes) || !codes.length) throw new Error('');
                regenForm.reset();
                regenForm.hidden = true;
                regenToggle.setAttribute('aria-expanded', 'false');
                showRecoveryCodes(regenWrap, codes, () => regenToggle.focus());
            } catch (err) {
                regenError.textContent = errorMessageFor(err, 'Couldn\'t make new recovery codes. Try again.');
            } finally {
                btn.disabled = false;
            }
        });
    }

    /**
     * Builds one row of the active-sessions list.
     *
     * Every value here is server data, and `device_type` derives from a
     * client-supplied User-Agent, so it is written with textContent rather
     * than interpolated into innerHTML. The whole row used to be a template
     * string of inline styles: rgba(255,255,255,0.05) on a near-white modal
     * (an invisible card with an invisible border) and a device name painted
     * `var(--text-color, #cdd6f4)` - a variable defined nowhere in the
     * project, so it always fell back to a pale grey at roughly 1.5:1.
     */
    function buildSessionRow(session, onRevoke) {
        const row = document.createElement('div');
        row.className = 'auth-session-row';

        const details = document.createElement('div');
        details.className = 'auth-session-details';

        const name = document.createElement('div');
        name.className = 'auth-session-device';
        const deviceType = session.device_type || 'Desktop Device';
        const icon = document.createElement('i');
        icon.className = deviceType.toLowerCase().includes('mobile')
            ? 'fas fa-mobile-screen'
            : 'fas fa-laptop';
        icon.setAttribute('aria-hidden', 'true');
        name.append(icon, document.createTextNode(` ${deviceType}`));

        const ip = document.createElement('div');
        ip.className = 'auth-session-ip';
        ip.textContent = `IP: ${session.ip_address ?? 'unknown'}`;

        details.append(name, ip);

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'btn-revoke-session';
        revokeBtn.dataset.sessionId = session.session_id;
        revokeBtn.textContent = 'Sign out';
        revokeBtn.setAttribute('aria-label', `Sign out ${deviceType}`);
        revokeBtn.addEventListener('click', () => onRevoke(session, revokeBtn, deviceType));

        row.append(details, revokeBtn);
        return row;
    }

    async function loadActiveSessionsUI() {
        const container = document.getElementById('sessions-list');
        const errEl = document.getElementById('sessions-error');
        if (!container) return;

        const note = (text) => {
            const p = document.createElement('p');
            p.className = 'auth-session-note';
            p.textContent = text;
            container.replaceChildren(p);
        };

        const renderSkeleton = () => {
            const frag = document.createDocumentFragment();
            for (let i = 0; i < 2; i++) {
                const skel = document.createElement('div');
                skel.className = 'auth-session-skeleton';
                skel.setAttribute('aria-hidden', 'true');
                const line1 = document.createElement('div');
                line1.className = 'auth-session-skeleton-line auth-session-skeleton-title';
                const line2 = document.createElement('div');
                line2.className = 'auth-session-skeleton-line auth-session-skeleton-sub';
                skel.append(line1, line2);
                frag.appendChild(skel);
            }
            container.replaceChildren(frag);
        };

        try {
            if (errEl) errEl.textContent = '';
            renderSkeleton();
            const sessions = await fetchActiveSessions();
            if (!sessions || sessions.length === 0) {
                note('No other devices are signed in.');
                return;
            }

            const onRevoke = async (session, btn, deviceType) => {
                // Revoking logs a device out and cannot be undone; it used to
                // happen on a single click, in the same dialog where deleting
                // the account correctly demands a password and a typed phrase.
                const ok = await confirmAction({
                    title: 'Sign out this device?',
                    body: `The session on ${deviceType} will be signed out immediately.`,
                    confirmLabel: 'Sign out',
                });
                if (!ok) return;

                const originalText = btn.textContent;
                btn.disabled = true;
                btn.textContent = 'Signing out…';
                try {
                    await revokeSpecificSession(session.session_id);
                    await loadActiveSessionsUI();
                    showToast('Device signed out.', 'success');
                } catch (e) {
                    if (errEl) errEl.textContent = errorMessageFor(e, 'Couldn\'t sign out that device. Try again.');
                    // Without this the row stayed disabled reading "Signing out…"
                    // until the modal was closed and reopened - every other
                    // async handler in this file restores its button.
                    btn.disabled = false;
                    btn.textContent = originalText;
                }
            };

            container.replaceChildren(...sessions.map((session) => buildSessionRow(session, onRevoke)));
        } catch (e) {
            if (errEl) errEl.textContent = errorMessageFor(e, 'Couldn\'t load your devices. Try again.');
            note('Couldn\'t load your devices.');
        }
    }

    const revokeOthersBtn = document.getElementById('revoke-others-btn');
    if (revokeOthersBtn) {
        revokeOthersBtn.addEventListener('click', async () => {
            const errEl = document.getElementById('sessions-error');
            const ok = await confirmAction({
                title: 'Sign out other devices?',
                body: 'Every device except this one will be signed out now.',
                confirmLabel: 'Log them out',
            });
            if (!ok) return;
            try {
                revokeOthersBtn.disabled = true;
                revokeOthersBtn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Signing out…';
                await revokeOtherSessions();
                await loadActiveSessionsUI();
            } catch (e) {
                if (errEl) errEl.textContent = errorMessageFor(e, 'Couldn\'t sign out your other devices. Try again.');
            } finally {
                revokeOthersBtn.disabled = false;
                revokeOthersBtn.innerHTML = 'Sign out other devices <i class="fas fa-right-from-bracket" aria-hidden="true"></i>';
            }
        });
    }

    function setupUsernameAvailability(inputEl, feedbackEl) {
        if (!inputEl || !feedbackEl) return;
        const USERNAME_REGEX = /^[a-z0-9][a-z0-9._-]{2,29}$/;
        let timer = null;

        inputEl.addEventListener('input', () => {
            clearTimeout(timer);
            const val = inputEl.value.trim().toLowerCase();
            feedbackEl.className = 'field-feedback';
            if (!val) {
                feedbackEl.textContent = '';
                return;
            }
            if (val.length < 3 || val.length > 30) {
                feedbackEl.className = 'field-feedback field-feedback--taken';
                feedbackEl.textContent = '3–30 characters required.';
                return;
            }
            if (!USERNAME_REGEX.test(val)) {
                feedbackEl.className = 'field-feedback field-feedback--taken';
                feedbackEl.textContent = 'Must start with a letter/number and use letters, numbers, ., _, or -';
                return;
            }

            feedbackEl.className = 'field-feedback field-feedback--checking';
            feedbackEl.textContent = 'Checking availability...';

            timer = setTimeout(async () => {
                const res = await checkUsernameAvailable(val);
                if (inputEl.value.trim().toLowerCase() !== val) return;
                if (res.available) {
                    feedbackEl.className = 'field-feedback field-feedback--available';
                    feedbackEl.textContent = 'Username is available!';
                } else {
                    feedbackEl.className = 'field-feedback field-feedback--taken';
                    feedbackEl.textContent = res.reason || 'Username is taken.';
                }
            }, 400);
        });
    }

    setupUsernameAvailability(
        document.getElementById('register-username'),
        document.getElementById('register-username-feedback')
    );
    setupUsernameAvailability(
        document.getElementById('username-input'),
        document.getElementById('username-feedback')
    );

    // Handle Register
    if (registerForm) {
        registerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const username = (document.getElementById('register-username')?.value || '').trim();
            const email = (document.getElementById('register-email')?.value || '').trim();
            const password = document.getElementById('register-password')?.value || '';
            const btn = registerForm.querySelector('button[type="submit"]');
            if (blockedBeforeSubmit(btn, registerError, registerPasswordInput)) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Loading...';
                btn.disabled = true;
                registerError.textContent = '';
                if (registerSuccess) {
                    registerSuccess.textContent = '';
                    registerSuccess.style.display = 'none';
                }
                document.getElementById('register-resend-verification')?.remove();

                await registerUser(email, password, username);

                /* Not signed in: the address has to be confirmed before
                   `authenticate_user` will issue a token. This used to toast
                   "You are signed in", close the dialog and announce
                   `auth-changed` - none of which was true - and in practice
                   never ran at all, because registerUser's auto-login threw the
                   403 straight into the catch below.

                   Nor can it say "Account created": the server answers the same
                   for an address that already has an account, and mails that
                   address a reminder instead of a link. The copy covers both. */
                registerForm.reset();
                const uFeedback = document.getElementById('register-username-feedback');
                if (uFeedback) {
                    uFeedback.textContent = '';
                    uFeedback.className = 'field-feedback';
                }
                if (typeof updatePasswordValidation === 'function') {
                    updatePasswordValidation();
                }
                if (registerSuccess) {
                    registerSuccess.textContent = REGISTER_SENT_MESSAGE;
                    registerSuccess.style.display = 'block';
                    // The link can be slow, spam-filed, or simply missed, and a
                    // second registration attempt sends no second link. Offer
                    // the resend where the visitor is.
                    offerVerificationResend(email, registerSuccess, 'register-resend-verification');
                } else {
                    showToast(REGISTER_SENT_MESSAGE, 'success');
                }

            } catch (err) {
                registerError.textContent = errorMessageFor(err, "Couldn't create your account. Try again.");
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Handle Change / Set Username Form Submit
    const usernameForm = document.getElementById('username-form');
    if (usernameForm) {
        usernameForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const uInput = document.getElementById('username-input');
            const uError = document.getElementById('username-error');
            const btn = usernameForm.querySelector('button[type="submit"]');
            const val = (uInput?.value || '').trim();
            if (!val) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Saving...';
                btn.disabled = true;
                if (uError) uError.textContent = '';

                const updatedUser = await changeUsername(val);
                usernameForm.reset();
                const uFeedback = document.getElementById('username-feedback');
                if (uFeedback) {
                    uFeedback.textContent = '';
                    uFeedback.className = 'field-feedback';
                }
                closeAuthModal();
                showToast('Username updated.', 'success');
                const navEmail = document.getElementById('nav-user-email');
                if (navEmail) navEmail.textContent = updatedUser.username || updatedUser.email;
                window.dispatchEvent(new Event('auth-changed'));
            } catch (err) {
                if (uError) uError.textContent = errorMessageFor(err, "Couldn't update username. Try again.");
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Handle Forgot Password
    if (forgotForm) {
        forgotForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = (document.getElementById('forgot-email')?.value || '').trim();
            const btn = forgotForm.querySelector('button[type="submit"]');
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Sending…';
                btn.disabled = true;
                forgotError.textContent = '';
                forgotSuccess.textContent = '';
                forgotSuccess.style.display = 'none';

                await requestPasswordReset(email);

                // Success
                forgotSuccess.textContent = 'If that email has an account, a reset link is on its way.';
                forgotSuccess.style.display = 'block';
                forgotForm.reset();
            } catch (err) {
                forgotError.textContent = errorMessageFor(err, "Couldn't send the reset link. Try again.");
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }
    // Real-time Password Validation for Change Password
    function updateChangePasswordValidation() {
        if (!changeNewPasswordInput) return;

        const val = changeNewPasswordInput.value;
        const confirmVal = changeConfirmPasswordInput ? changeConfirmPasswordInput.value : '';

        const hasLength = val.length >= 8;
        const hasUpper = /[A-Z]/.test(val);
        const hasNumber = /[0-9]/.test(val);
        const hasSpecial = /[^A-Za-z0-9]/.test(val);

        function toggleCheckItem(el, isValid) {
            if (!el) return;
            const icon = el.querySelector('i');
            if (isValid) {
                el.className = 'checklist-item valid';
                if (icon) icon.className = 'fas fa-check-circle';
            } else {
                if (val.length > 0) {
                    el.className = 'checklist-item invalid';
                    if (icon) icon.className = 'fas fa-times-circle';
                } else {
                    el.className = 'checklist-item';
                    if (icon) icon.className = 'far fa-circle';
                }
            }
        }

        toggleCheckItem(changeReqLength, hasLength);
        toggleCheckItem(changeReqUpper, hasUpper);
        toggleCheckItem(changeReqNumber, hasNumber);
        toggleCheckItem(changeReqSpecial, hasSpecial);

        let score = 0;
        if (val.length > 0) {
            if (hasLength) score++;
            if (hasUpper) score++;
            if (hasNumber) score++;
            if (hasSpecial) score++;
        }

        if (changePwStrengthBar && changePwStrengthText) {
            changePwStrengthBar.className = 'password-strength-meter';
            if (val.length === 0) {
                changePwStrengthText.textContent = 'Strength: Weak';
                changePwStrengthText.style.color = 'var(--text-muted)';
            } else {
                if (score <= 2) {
                    changePwStrengthBar.classList.add('weak');
                    changePwStrengthText.textContent = 'Strength: Weak';
                    changePwStrengthText.style.color = 'var(--color-error)';
                } else if (score === 3) {
                    changePwStrengthBar.classList.add('medium');
                    changePwStrengthText.textContent = 'Strength: Medium';
                    changePwStrengthText.style.color = 'var(--color-warning)';
                } else if (score === 4) {
                    changePwStrengthBar.classList.add('strong');
                    changePwStrengthText.textContent = 'Strength: Strong';
                    changePwStrengthText.style.color = 'var(--color-success)';
                }
            }
        }

        let matches = false;
        if (changeConfirmPasswordInput && changeConfirmMatchText) {
            if (confirmVal.length === 0) {
                changeConfirmMatchText.textContent = '';
                changeConfirmMatchText.className = 'confirm-password-match-text';
            } else if (val === confirmVal) {
                changeConfirmMatchText.textContent = 'Passwords match';
                changeConfirmMatchText.className = 'confirm-password-match-text valid';
                matches = true;
            } else {
                changeConfirmMatchText.textContent = 'Passwords do not match';
                changeConfirmMatchText.className = 'confirm-password-match-text invalid';
            }
        } else {
            matches = val === confirmVal;
        }

        const allCriteriaMet = hasLength && hasUpper && hasNumber && hasSpecial;
        const hasCurrentPassword = changeCurrentPasswordInput && changeCurrentPasswordInput.value.length > 0;
        setSubmitReadiness(
            changePwSubmitBtn,
            allCriteriaMet && matches && hasCurrentPassword,
            !hasCurrentPassword
                ? 'Enter your current password.'
                : !allCriteriaMet
                    ? 'Your new password needs at least 8 characters, an uppercase letter, a number and a symbol.'
                    : 'The two new passwords do not match.'
        );
    }

    if (changeCurrentPasswordInput) changeCurrentPasswordInput.addEventListener('input', updateChangePasswordValidation);
    if (changeNewPasswordInput) changeNewPasswordInput.addEventListener('input', updateChangePasswordValidation);
    if (changeConfirmPasswordInput) changeConfirmPasswordInput.addEventListener('input', updateChangePasswordValidation);
    // Seeded once so readiness is never merely "unset". The four forms are
    // `required` throughout, which stops an entirely empty submit, but the
    // cross-field rules - complexity, "passwords match", the typed DELETE -
    // only ran on `input`, so a browser autofill that fires no input event
    // would have left the guard with nothing to check.
    updateChangePasswordValidation();


    // Handle Change Password Form Submit
    if (changePasswordForm) {
        changePasswordForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPassword = changeCurrentPasswordInput.value;
            const newPassword = changeNewPasswordInput.value;
            const btn = changePasswordForm.querySelector('button[type="submit"]');
            if (blockedBeforeSubmit(btn, document.getElementById('change-pw-error'), changeCurrentPasswordInput)) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Updating...';
                btn.disabled = true;
                if (changePwError) changePwError.textContent = '';
                if (changePwSuccess) {
                    changePwSuccess.textContent = '';
                    changePwSuccess.style.display = 'none';
                }

                await changePassword(currentPassword, newPassword);

                if (changePwSuccess) {
                    changePwSuccess.textContent = 'Password changed.';
                    changePwSuccess.style.display = 'block';
                }
                changePasswordForm.reset();
                updateChangePasswordValidation();

                setTimeout(() => {
                    closeAuthModal();
                }, 1500);
            } catch (err) {
                if (changePwError) {
                    changePwError.textContent = errorMessageFor(err, "Your password wasn't changed. Try again.");
                }
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Reset Password Form Handling & Real-time Validation
    const resetPasswordForm = document.getElementById('reset-password-form');
    const resetTokenInput = document.getElementById('reset-token-input');
    const resetNewPasswordInput = document.getElementById('reset-new-password');
    const resetConfirmPasswordInput = document.getElementById('reset-confirm-password');
    const resetPwSubmitBtn = document.getElementById('reset-pw-submit-btn');
    const resetConfirmMatchText = document.getElementById('reset-confirm-match-text');
    const resetPwError = document.getElementById('reset-pw-error');
    const resetPwSuccess = document.getElementById('reset-pw-success');

    const resetReqLength = document.getElementById('reset-req-length');
    const resetReqUpper = document.getElementById('reset-req-upper');
    const resetReqNumber = document.getElementById('reset-req-number');
    const resetReqSpecial = document.getElementById('reset-req-special');

    const resetPwStrengthBar = document.getElementById('reset-pw-strength-bar');
    const resetPwStrengthText = document.getElementById('reset-pw-strength-text');

    function updateResetPasswordValidation() {
        if (!resetNewPasswordInput) return;

        const val = resetNewPasswordInput.value;
        const confirmVal = resetConfirmPasswordInput ? resetConfirmPasswordInput.value : '';

        const hasLength = val.length >= 8;
        const hasUpper = /[A-Z]/.test(val);
        const hasNumber = /[0-9]/.test(val);
        const hasSpecial = /[^A-Za-z0-9]/.test(val);

        function toggleCheckItem(el, isValid) {
            if (!el) return;
            const icon = el.querySelector('i');
            if (isValid) {
                el.className = 'checklist-item valid';
                if (icon) icon.className = 'fas fa-check-circle';
            } else {
                if (val.length > 0) {
                    el.className = 'checklist-item invalid';
                    if (icon) icon.className = 'fas fa-times-circle';
                } else {
                    el.className = 'checklist-item';
                    if (icon) icon.className = 'far fa-circle';
                }
            }
        }

        toggleCheckItem(resetReqLength, hasLength);
        toggleCheckItem(resetReqUpper, hasUpper);
        toggleCheckItem(resetReqNumber, hasNumber);
        toggleCheckItem(resetReqSpecial, hasSpecial);

        let score = 0;
        if (val.length > 0) {
            if (hasLength) score++;
            if (hasUpper) score++;
            if (hasNumber) score++;
            if (hasSpecial) score++;
        }

        if (resetPwStrengthBar && resetPwStrengthText) {
            resetPwStrengthBar.className = 'password-strength-meter';
            if (val.length === 0) {
                resetPwStrengthText.textContent = 'Strength: Weak';
                resetPwStrengthText.style.color = 'var(--text-muted)';
            } else {
                if (score <= 2) {
                    resetPwStrengthBar.classList.add('weak');
                    resetPwStrengthText.textContent = 'Strength: Weak';
                    resetPwStrengthText.style.color = 'var(--color-error)';
                } else if (score === 3) {
                    resetPwStrengthBar.classList.add('medium');
                    resetPwStrengthText.textContent = 'Strength: Medium';
                    resetPwStrengthText.style.color = 'var(--color-warning)';
                } else if (score === 4) {
                    resetPwStrengthBar.classList.add('strong');
                    resetPwStrengthText.textContent = 'Strength: Strong';
                    resetPwStrengthText.style.color = 'var(--color-success)';
                }
            }
        }

        let matches = false;
        if (resetConfirmPasswordInput && resetConfirmMatchText) {
            if (confirmVal.length === 0) {
                resetConfirmMatchText.textContent = '';
                resetConfirmMatchText.className = 'confirm-password-match-text';
            } else if (val === confirmVal) {
                resetConfirmMatchText.textContent = 'Passwords match';
                resetConfirmMatchText.className = 'confirm-password-match-text valid';
                matches = true;
            } else {
                resetConfirmMatchText.textContent = 'Passwords do not match';
                resetConfirmMatchText.className = 'confirm-password-match-text invalid';
            }
        } else {
            matches = val === confirmVal;
        }

        const allCriteriaMet = hasLength && hasUpper && hasNumber && hasSpecial;
        setSubmitReadiness(
            resetPwSubmitBtn,
            allCriteriaMet && matches,
            !allCriteriaMet
                ? 'Your new password needs at least 8 characters, an uppercase letter, a number and a symbol.'
                : 'The two passwords do not match.'
        );
    }

    if (resetNewPasswordInput) {
        resetNewPasswordInput.addEventListener('input', updateResetPasswordValidation);
    }
    if (resetConfirmPasswordInput) {
        resetConfirmPasswordInput.addEventListener('input', updateResetPasswordValidation);
    }
    // Seeded once so readiness is never merely "unset". The four forms are
    // `required` throughout, which stops an entirely empty submit, but the
    // cross-field rules - complexity, "passwords match", the typed DELETE -
    // only ran on `input`, so a browser autofill that fires no input event
    // would have left the guard with nothing to check.
    updateResetPasswordValidation();


    if (resetPasswordForm) {
        resetPasswordForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const token = resetTokenInput ? resetTokenInput.value : '';
            const newPassword = resetNewPasswordInput ? resetNewPasswordInput.value : '';
            const btn = resetPasswordForm.querySelector('button[type="submit"]');
            if (blockedBeforeSubmit(btn, document.getElementById('reset-pw-error'), resetNewPasswordInput)) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Saving…';
                btn.disabled = true;
                if (resetPwError) resetPwError.textContent = '';
                if (resetPwSuccess) {
                    resetPwSuccess.textContent = '';
                    resetPwSuccess.style.display = 'none';
                }

                const result = await resetPassword(token, newPassword);

                if (resetPwSuccess) {
                    resetPwSuccess.textContent = result.message || 'Password saved. Sign in with your new password.';
                    resetPwSuccess.style.display = 'block';
                }
                resetPasswordForm.reset();
                updateResetPasswordValidation();

                setTimeout(() => {
                    switchTab('login');
                }, 2000);
            } catch (err) {
                if (resetPwError) {
                    resetPwError.textContent = errorMessageFor(err, "Your password wasn't changed. Try again, or request a new reset link.");
                }
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // Delete Account Form Handling & Real-time Validation
    const deleteAccountForm = document.getElementById('delete-account-form');
    const deleteCurrentPasswordInput = document.getElementById('delete-current-password');
    const deleteConfirmPhraseInput = document.getElementById('delete-confirm-phrase');
    const deleteAccountSubmitBtn = document.getElementById('delete-account-submit-btn');
    const deleteAccountError = document.getElementById('delete-account-error');
    const deleteAccountSuccess = document.getElementById('delete-account-success');

    function updateDeleteAccountValidation() {
        if (!deleteCurrentPasswordInput || !deleteConfirmPhraseInput || !deleteAccountSubmitBtn) return;
        const hasPw = deleteCurrentPasswordInput.value.length > 0;
        const phraseMatch = deleteConfirmPhraseInput.value.trim().toUpperCase() === 'DELETE';
        setSubmitReadiness(
            deleteAccountSubmitBtn,
            hasPw && phraseMatch,
            !hasPw ? 'Enter your current password.' : 'Type DELETE to confirm.'
        );
    }

    if (deleteCurrentPasswordInput) deleteCurrentPasswordInput.addEventListener('input', updateDeleteAccountValidation);
    if (deleteConfirmPhraseInput) deleteConfirmPhraseInput.addEventListener('input', updateDeleteAccountValidation);
    // Seeded once so readiness is never merely "unset". The four forms are
    // `required` throughout, which stops an entirely empty submit, but the
    // cross-field rules - complexity, "passwords match", the typed DELETE -
    // only ran on `input`, so a browser autofill that fires no input event
    // would have left the guard with nothing to check.
    updateDeleteAccountValidation();


    if (deleteAccountForm) {
        deleteAccountForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const currentPassword = deleteCurrentPasswordInput.value;
            const phrase = deleteConfirmPhraseInput.value;
            const btn = deleteAccountForm.querySelector('button[type="submit"]');
            if (blockedBeforeSubmit(btn, deleteAccountError, deleteCurrentPasswordInput)) return;
            const originalText = btn.innerHTML;

            try {
                btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Deleting…';
                btn.disabled = true;
                if (deleteAccountError) deleteAccountError.textContent = '';
                if (deleteAccountSuccess) {
                    deleteAccountSuccess.textContent = '';
                    deleteAccountSuccess.style.display = 'none';
                }

                const result = await deleteAccount(currentPassword, phrase);

                if (deleteAccountSuccess) {
                    deleteAccountSuccess.textContent = result.message || 'Account deactivated. Sign in within 30 days to restore it.';
                    deleteAccountSuccess.style.display = 'block';
                }
                deleteAccountForm.reset();
                updateDeleteAccountValidation();

                setTimeout(async () => {
                    closeAuthModal();
                    await logoutUser();
                }, 1800);
            } catch (err) {
                if (deleteAccountError) {
                    deleteAccountError.textContent = errorMessageFor(err, "Your account wasn't deleted. Try again.");
                }
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    }

    // A reset, verification or sign-in link this page was opened from.
    const linkTokens = takeAuthLinkTokens();
    const resetTokenParam = linkTokens.reset_token;
    if (resetTokenParam) {
        if (resetTokenInput) resetTokenInput.value = resetTokenParam;
        if (modal) openAuthModal('reset-password');
        const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
        window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
    }

    const verifyTokenParam = linkTokens.verify_token;
    if (verifyTokenParam) {
        (async () => {
            try {
                const result = await verifyEmail(verifyTokenParam);
                showToast(result?.message || 'Email address confirmed.', 'success');
                if (modal) openAuthModal('login');
            } catch (e) {
                if (modal) openAuthModal('login');
                if (loginError) {
                    loginError.textContent = errorMessageFor(e, 'Couldn\'t confirm that email address. Request a new confirmation link.');
                }
            }
            // Strip the token from the address bar either way: it is a
            // single-use credential and does not belong in history or in a
            // shared link.
            const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
            window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
        })();
    }

    const magicTokenParam = linkTokens.magic_token;
    if (magicTokenParam) {
        (async () => {
            const cleanUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
            // Login CSRF: anyone can mail a link for their own account, or
            // plant one on a page, and redeeming it on open signed this browser
            // into the sender's account - replacing the visitor's own session -
            // with nothing on screen to say so. Nothing is redeemed until the
            // visitor agrees. The hint is the full address the server put in
            // the token (domain as punycode); it is read unverified, so it only labels the choice,
            // and confirmAction sets it as text, never markup.
            const hint = readTokenClaim(magicTokenParam, 'hint');
            const replacing = Boolean(getAuthToken());
            const ok = await confirmAction({
                title: 'Finish signing in?',
                body: `This link signs this browser in as ${hint || 'the account it was sent for'}.` +
                    (replacing ? " You're already signed in here, and continuing replaces that session." : '') +
                    " If you didn't ask for it, choose Not now.",
                confirmLabel: 'Sign in',
                cancelLabel: 'Not now',
                destructive: false,
            });
            if (!ok) {
                // The token is single-use either way; keep it out of history.
                window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
                return;
            }
            try {
                if (modal) openAuthModal('login');
                const result = await verifyMagicLink(magicTokenParam);
                if (result.requires_2fa) {
                    const preInput = document.getElementById('2fa-pre-auth-token-input');
                    if (preInput) preInput.value = result.pre_auth_token;
                    switchTab('2fa-verify');
                } else {
                    closeAuthModal();
                    window.dispatchEvent(new Event('auth-changed'));
                }
            } catch (e) {
                switchTab('login');
                if (loginError) loginError.textContent = errorMessageFor(e, "This sign-in link didn't work. Request a new one.");
            }
            window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
        })();
    }

    // Setup Navigation UI
    setupNavUI();
    window.addEventListener('auth-changed', setupNavUI);
}

/* Scopes the header's document-level listeners to one render. setupNavUI runs
   on every `auth-changed` - login, logout, 2FA, a failed refresh - and used to
   add a fresh outside-click listener each time without removing the last,
   each one holding the dropdown that render had just thrown away. Aborting
   the previous controller removes them. */
let navUserMenuListeners = null;

async function setupNavUI() {
    navUserMenuListeners?.abort();
    navUserMenuListeners = null;

    let authContainer = document.getElementById('nav-auth-container') || document.querySelector('.nav-auth-container');
    if (!authContainer) {
        const parentContainer = document.querySelector('.header-actions');
        if (!parentContainer) return;

        const themeToggleBtn = document.getElementById('theme-toggle') || document.getElementById('hamburger-toggle');
        authContainer = document.createElement('div');
        authContainer.className = 'nav-auth-container';
        authContainer.id = 'nav-auth-container';
        if (themeToggleBtn) {
            parentContainer.insertBefore(authContainer, themeToggleBtn);
        } else {
            parentContainer.appendChild(authContainer);
        }
    }

    if (getAuthToken()) {
        try {
            // Fetch user info
            const res = await authenticatedFetch(`${API_BASE}/auth/me`);
            if (res.ok) {
                const user = await res.json();
                const initial = (user.username || user.email).charAt(0).toUpperCase();

                /* A disclosure button: it opens a panel of ordinary buttons,
                   so Tab walks through them and arrow keys are a shortcut on
                   top. It used to be a <div aria-haspopup> with no role, no
                   tab stop and a one-letter name - Logout, 2FA and the rest
                   were unreachable from a keyboard (WCAG 2.1.1), and the
                   dialog-close focus fallback above called .focus() on a node
                   that cannot take it. */
                // Each staff link is offered to an account holding what it
                // opens (ADR-037, js/permissions.js): Admin to the admin and to
                // a superuser with owner analytics, the client error report or
                // visitor IP activity; Hunter and Quant to one holding that
                // permission. Each page asks the API again before it shows
                // anything. Only constants are interpolated here. The check is
                // js/permissions.js's `holds`, inlined so the SPA's critical
                // bundle does not carry the staff pages' permission copy.
                const held = user.role === 'admin'
                    ? ['owner_analytics', 'client_errors', 'visitor_ips', 'hunter', 'quant']
                    : user.role === 'superuser' && Array.isArray(user.permissions) ? user.permissions : [];
                const holds = (key) => held.includes(key);
                const staffItems = [
                    ['owner_analytics', 'client_errors', 'visitor_ips'].some(holds)
                        ? `<a href="/admin" class="nav-dropdown-item" id="nav-admin-btn">
                            <i class="fas fa-chart-line" aria-hidden="true"></i> Admin
                        </a>`
                        : '',
                    holds('hunter')
                        ? `<a href="/hunter.html" class="nav-dropdown-item" id="nav-hunter-btn">
                            <i class="fas fa-briefcase" aria-hidden="true"></i> Hunter
                        </a>`
                        : '',
                    holds('quant')
                        ? `<a href="/quant.html" class="nav-dropdown-item" id="nav-quant-btn">
                            <i class="fas fa-scale-balanced" aria-hidden="true"></i> Quant
                        </a>`
                        : '',
                ].join('');
                const adminItem = staffItems
                    ? `${staffItems}
                        <hr class="nav-dropdown-sep">`
                    : '';
                /* Grouped by what each item does: go somewhere, secure the
                   account, leave. Delete sat between Change password and
                   Sign out, one slip from the everyday exit; it is last now,
                   behind its own rule. The head says whose menu this is. */
                authContainer.innerHTML = `
                    <button type="button" class="nav-user-profile" id="nav-user-btn" aria-expanded="false" aria-controls="nav-user-dropdown">
                        <span class="nav-user-icon" aria-hidden="true">${escapeHTML(initial)}</span>
                    </button>
                    <div class="nav-user-dropdown" id="nav-user-dropdown">
                        <div class="nav-user-dropdown-container">
                            <p class="nav-dropdown-head">Signed in as <strong id="nav-user-email"></strong></p>
                            ${adminItem}
                            <button type="button" class="nav-dropdown-item" id="nav-username-btn">
                                <i class="fas fa-user" aria-hidden="true"></i> ${user.username ? 'Change username' : 'Set username'}
                            </button>
                            <button type="button" class="nav-dropdown-item" id="nav-change-pw-btn">
                                <i class="fas fa-key" aria-hidden="true"></i> Change password
                            </button>
                            <button type="button" class="nav-dropdown-item" id="nav-2fa-btn">
                                <i class="fas fa-shield-halved" aria-hidden="true"></i> ${user.is_totp_enabled ? 'Manage 2FA' : 'Set up 2FA'}
                            </button>
                            <button type="button" class="nav-dropdown-item" id="nav-sessions-btn">
                                <i class="fas fa-laptop" aria-hidden="true"></i> Signed-in devices
                            </button>
                            <hr class="nav-dropdown-sep">
                            <button type="button" class="nav-dropdown-item" id="nav-logout-btn">
                                <i class="fas fa-right-from-bracket" aria-hidden="true"></i> Sign out
                            </button>
                            <hr class="nav-dropdown-sep">
                            <button type="button" class="nav-dropdown-item nav-dropdown-item--danger" id="nav-delete-account-btn">
                                <i class="fas fa-trash-can" aria-hidden="true"></i> Delete account
                            </button>
                        </div>
                    </div>
                `;
                document.getElementById('nav-user-email').textContent = user.username || user.email;

                const profileBtn = document.getElementById('nav-user-btn');
                const dropdown = document.getElementById('nav-user-dropdown');
                const usernameBtn = document.getElementById('nav-username-btn');
                const btn2FA = document.getElementById('nav-2fa-btn');
                const sessionsBtn = document.getElementById('nav-sessions-btn');
                const changePwBtn = document.getElementById('nav-change-pw-btn');
                const deleteAccountBtn = document.getElementById('nav-delete-account-btn');
                const logoutBtn = document.getElementById('nav-logout-btn');
                const menuItems = () => Array.from(dropdown.querySelectorAll('.nav-dropdown-item'));

                // The username is the visitor's own input, so it reaches the
                // DOM through setAttribute and never through the template.
                const accountLabel = `Account menu for ${user.username || user.email}`;
                profileBtn.setAttribute('aria-label', accountLabel);
                profileBtn.title = accountLabel;

                const closeMenu = ({ restoreFocus = false } = {}) => {
                    dropdown.classList.remove('show');
                    profileBtn.setAttribute('aria-expanded', 'false');
                    authContainer.classList.remove('is-open');
                    document.body.classList.remove('dropdown-open');
                    if (restoreFocus) profileBtn.focus();
                };

                const openMenu = () => {
                    closeAllDropdowns();
                    dropdown.classList.add('show');
                    profileBtn.setAttribute('aria-expanded', 'true');
                    authContainer.classList.add('is-open');
                    document.body.classList.add('dropdown-open');
                    // Next frame: the panel transitions in from
                    // visibility:hidden and cannot take focus until that has
                    // applied - the same reason as the header dropdowns in
                    // navigation.js.
                    requestAnimationFrame(() => menuItems()[0]?.focus());
                };

                profileBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (dropdown.classList.contains('show')) closeMenu();
                    else openMenu();
                });

                dropdown.addEventListener('keydown', (e) => {
                    const items = menuItems();
                    const index = items.indexOf(document.activeElement);
                    let next = null;
                    if (e.key === 'ArrowDown') next = items[(index + 1) % items.length];
                    else if (e.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
                    else if (e.key === 'Home') next = items[0];
                    else if (e.key === 'End') next = items[items.length - 1];
                    else if (e.key === 'Escape') {
                        // navigation.js closes every header panel on Escape
                        // too, but has no toggle to hand focus back to for
                        // this one, so it would land on <body>.
                        closeMenu({ restoreFocus: true });
                        return;
                    }
                    if (!next) return;
                    e.preventDefault();
                    next.focus();
                });

                // Tabbing out closes it without taking focus back, so Tab
                // carries on to the next control. Only when focus demonstrably
                // went somewhere else: Safari does not focus a button on click,
                // so pressing an item there blurs with no relatedTarget, and
                // closing on that would hide the item under the pointer before
                // its click landed. Outside clicks have their own listener.
                dropdown.addEventListener('focusout', (e) => {
                    const to = e.relatedTarget;
                    if (!to || dropdown.contains(to) || to === profileBtn) return;
                    if (dropdown.classList.contains('show')) closeMenu();
                });

                // Aborted again here, not only on entry: two auth-changed events
                // in quick succession overlap across the /auth/me await, and the
                // later render is the one whose listener should survive.
                navUserMenuListeners?.abort();
                navUserMenuListeners = new AbortController();
                document.addEventListener('click', (e) => {
                    if (dropdown && !dropdown.contains(e.target) && !profileBtn.contains(e.target)) {
                        closeMenu();
                    }
                }, { signal: navUserMenuListeners.signal });

                /* Each item closes the menu and puts focus back on the button
                   BEFORE it asks for its dialog: openModal records the active
                   element as the place to return to, and the item itself is
                   visibility:hidden by the time that dialog closes. Closing
                   also resets aria-expanded, which the bare class removal
                   these used to do left at "true". */
                const menuAction = (eventName) => () => {
                    closeMenu({ restoreFocus: true });
                    window.dispatchEvent(new Event(eventName));
                };

                // Routes on state. The label used to read "2FA Enabled" while
                // the handler still asked to enrol, so an enrolled user got the
                // enrolment panel and the server's refusal to reissue a live
                // secret - an empty QR frame, an empty "Secret Key:" and an
                // error naming a Disable control that did not exist.
                usernameBtn?.addEventListener('click', menuAction('request-change-username-modal'));
                btn2FA?.addEventListener('click', menuAction(
                    user.is_totp_enabled ? 'request-2fa-manage-modal' : 'request-2fa-setup-modal'
                ));
                sessionsBtn?.addEventListener('click', menuAction('request-sessions-modal'));
                changePwBtn?.addEventListener('click', menuAction('request-change-password-modal'));
                deleteAccountBtn?.addEventListener('click', menuAction('request-delete-account-modal'));

                logoutBtn.addEventListener('click', async () => {
                    await logoutUser();
                    // Same reason as the sign-in toast: the nav icon swapping
                    // back is not feedback anyone hears, or reliably notices.
                    showToast('Signed out.', 'success');
                    // The re-render replaced the button that held focus.
                    requestAnimationFrame(() => {
                        if (document.activeElement && document.activeElement !== document.body) return;
                        document.getElementById('nav-login-btn')?.focus();
                    });
                });

                if (!user.username && typeof sessionStorage !== 'undefined' && !sessionStorage.getItem('username_nudge_shown')) {
                    sessionStorage.setItem('username_nudge_shown', '1');
                    showToast('Add a username in your account menu to sign in faster.', 'info');
                }

                return; // Successfully setup logged-in state
            } else if (isRejectedResponse(res)) {
                // The server refused the credential. This is the only branch
                // that may destroy it. Not `isCredentialRejection(res.status)`:
                // when the refresh behind this 401 was rate-limited or failed,
                // authenticatedFetch deliberately kept the tokens and handed
                // back the original 401, and reading the status alone undid
                // that decision here.
                clearTokens();
            }
            /* Anything else - 429 from the rate limiter, a 5xx while the
               database is restarting, a 502 mid-deploy - says nothing about
               whether the visitor is signed in, so the tokens stay. This used
               to clear them, which is why a couple of hard refreshes on the
               activity page signed you out: that page is the chattiest in the
               app, its loads push the shared per-minute budget over, and the
               429 that came back for /auth/me was read as "not logged in".
               The header falls back to the login button for this load only;
               the next one restores the session. */
        } catch (e) {
            // The request never completed. Same reasoning: not a signal about
            // the credential, so it survives to be retried.
            console.error("Failed to fetch user profile", e);
        }
    }

    // Logged out state
    authContainer.innerHTML = `
        <button class="header-icon-btn nav-auth-btn" id="nav-login-btn" title="Sign in" aria-label="Sign in">
            <i class="fas fa-right-to-bracket" aria-hidden="true"></i>
        </button>
    `;

    // No direct listener here: the delegated document-level handler below
    // already fires `request-login-modal` for #nav-login-btn, and it keeps
    // working across the innerHTML re-render this function performs. Binding
    // both meant one click dispatched the event twice.
}

// Global delegated click listener for login button navigation
document.addEventListener('click', (e) => {
    const loginTrigger = e.target.closest('#nav-login-btn');
    if (loginTrigger) {
        window.dispatchEvent(new Event('request-login-modal'));
    }
});

// Auto-init when loaded
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAuthUI);
} else {
    initAuthUI();
}
