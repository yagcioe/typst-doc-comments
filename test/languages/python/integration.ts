// Tests in VS Code with Pylance, on fixture/sample.py.
import assert from 'node:assert/strict';
import { IMAGE, IMAGE_END, countImages, requires, open, hover, ours, until, shownImages, type Tests } from '../../integration/helpers';

export const tests: Tests = {
  async 'Pylance: its own hover contains the images'() {
    requires('ms-python.vscode-pylance');
    const { uri, editor, find } = await open('python/sample.py');
    const position = find('area(2.0');
    const all = await until(async () => {
      const r = await hover(uri, position);
      return r.some((v) => v.includes('def area') && countImages(v) > 0) && ours(r).length === 1 && r;
    });
    assert.ok(all, `not integrated: ${JSON.stringify((await hover(uri, position)).map((v) => v.slice(0, 200)))}`);
    assert.equal(countImages(ours(all)[0] ?? ''), 2);
    // The source is only in the images' alt text, not shown as code.
    assert.ok(!all.join().replace(new RegExp(`${IMAGE}[^)"]*${IMAGE_END}`, 'g'), '').includes('integral_0'));
    await shownImages(editor, position, 2, 'python');
    assert.ok((await hover(uri, find('print('))).some((v) => v.includes('print')));
  },
};
