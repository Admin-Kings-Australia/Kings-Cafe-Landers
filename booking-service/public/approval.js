const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const review = document.getElementById('review'),
  buttons = document.getElementById('buttons');
async function submit(decision) {
  buttons.hidden = true;
  try {
    const response = await fetch('/reservation-approval', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ token, decision }),
    });
    const value = await response.json();
    if (value.state === 'review') {
      review.textContent =
        value.details +
        '\nExpires at ' +
        new Date(value.expires).toLocaleTimeString('en-AU', { timeZone: 'Australia/Brisbane' }) +
        ' Brisbane time.';
      buttons.hidden = false;
    } else {
      review.textContent =
        { approved: 'Approved. Return to your call to continue.', denied: 'Access denied.' }[value.state] ||
        'This link is unavailable or has expired.';
    }
  } catch {
    review.textContent = 'We could not check the result. Ask the team for help.';
  }
}
for (const button of buttons.querySelectorAll('button')) button.onclick = () => submit(button.value);
submit('review');
