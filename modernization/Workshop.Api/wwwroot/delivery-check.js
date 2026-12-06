const page = document.querySelector('main');
const status = document.querySelector('#status');

try {
  const [releaseResponse, fixtureResponse] = await Promise.all([
    fetch('/release.json'),
    fetch('/workshop/fixture'),
  ]);
  if (!releaseResponse.ok || !fixtureResponse.ok) {
    throw new Error('The staged release manifest and database-backed fixture must both be available.');
  }

  const release = await releaseResponse.json();
  const fixture = await fixtureResponse.json();
  const servedBackend = fixtureResponse.headers.get('X-Crossworld-Revision');
  if (!/^[a-f0-9]{40}$/u.test(release.frontend) || release.testedBackend !== servedBackend) {
    throw new Error('The served backend revision differs from the frontend release manifest.');
  }

  document.querySelector('#frontend').textContent = release.frontend;
  document.querySelector('#backend').textContent = servedBackend;
  document.querySelector('#fixture').textContent = fixture.title;
  status.textContent = 'The staged frontend and backend match and the fixture is readable.';
  page.dataset.state = 'verified';
} catch (error) {
  status.textContent = error.message;
  page.dataset.state = 'failed';
}
