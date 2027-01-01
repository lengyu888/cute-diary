const themes = {
  cute: ['草莓可爱', '粉色点点 · 奶油纸', '#f9e6ec'],
  ivory: ['米白纸页', '胡桃木 · 细横线', '#e8dece'],
  forest: ['青森手记', '鼠尾草绿 · 方格纸', '#d5e4da'],
  night: ['月下夜读', '深靛蓝 · 微光纸', '#181d2a']
};

export function selectTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = themes[theme][2];
  document.querySelectorAll('[data-paper]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.paper === theme));
  });
}
const initial = document.documentElement.dataset.theme;
selectTheme(Object.hasOwn(themes, initial) ? initial : 'cute');

export function renderThemes(body, change) {
  body.innerHTML = '<div class="papers">' + Object.entries(themes).map(([id, [title, note]]) =>
    `<button class="paper-sample" data-paper="${id}" data-theme="${id}" type="button">
      <span aria-hidden="true"><i></i></span><strong>${title}</strong><small>${note}</small>
    </button>`).join('') + '</div>';
  selectTheme(document.documentElement.dataset.theme);
  body.querySelectorAll('[data-paper]').forEach(button => {
    button.onclick = () => {
      if (change) return change(button.dataset.paper);
      selectTheme(button.dataset.paper);
      try { localStorage.setItem('cute-diary-theme', button.dataset.paper); } catch { /* 当前页仍可用 */ }
    };
  });
}

// 密码只通过原生模态框传给当前操作，结束后清空输入框。
export function askPassword(title, note, { create = false, check, locked = false } = {}) {
  const dialog = document.querySelector('#passwordDialog');
  const form = dialog.querySelector('form');
  const input = dialog.querySelector('#passwordValue');
  const repeat = dialog.querySelector('#passwordRepeat');
  const error = dialog.querySelector('#passwordError');
  const submit = dialog.querySelector('#passwordSubmit');
  const cancel = dialog.querySelector('#passwordCancel');
  dialog.querySelector('#passwordTitle').textContent = title;
  dialog.querySelector('#passwordNote').textContent = note;
  dialog.querySelector('#passwordRepeatLabel').hidden = !create;
  input.autocomplete = create ? 'new-password' : 'current-password';
  repeat.disabled = !create;
  error.textContent = '';
  cancel.hidden = locked;
  submit.textContent = locked ? '解锁' : '确定';
  dialog.showModal();
  input.focus();
  return new Promise(resolve => {
    function done(value) {
      form.reset();
      dialog.close();
      form.onsubmit = dialog.oncancel = cancel.onclick = null;
      resolve(value);
    }
    cancel.onclick = () => done(null);
    dialog.oncancel = event => {
      event.preventDefault();
      if (!locked && !submit.disabled) done(null);
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const password = input.value;
      submit.disabled = cancel.disabled = true;
      try {
        if (create && password.trim().length < 8) throw new Error('请设置至少 8 位密码');
        if (create && password !== repeat.value) throw new Error('两次密码不一致');
        if (check) await check(password);
        done(check ? true : password);
      } catch (err) {
        error.textContent = err.message;
        input.select();
      } finally { submit.disabled = cancel.disabled = false; }
    };
  });
}
