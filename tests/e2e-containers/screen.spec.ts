/**
 * The screen of a bot's isolated computer, through the real app: turned on, drawn, then
 * controlled with the person's own pointer.
 */
import { spawnSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createBot, launch, newDataDir, openComputer, removeDataDir, shot } from '../e2e/app';
import { E2E_PREFIX } from './engine';

const env = { KOZMO_ENGINE_PREFIX: E2E_PREFIX };

function computerContainer(): string {
  const out = spawnSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' });
  const name = out.stdout.split('\n').find((n) => n.startsWith(`${E2E_PREFIX}computer-`));
  if (!name) throw new Error('No computer container is running');
  return name;
}

function inComputer(script: string): string {
  const out = spawnSync('docker', ['exec', computerContainer(), '/bin/sh', '-c', script], {
    encoding: 'utf8',
  });
  return `${out.stdout}${out.stderr}`.trim();
}

/** How many different colours the drawn screen has: a desktop has many, a blank one has one. */
async function coloursOnScreen(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="screen"] canvas');
    if (!canvas || canvas.width < 200) return 0;
    const context = canvas.getContext('2d');
    if (!context) return 0;
    const seen = new Set<number>();
    for (let y = 4; y < canvas.height; y += Math.max(1, Math.floor(canvas.height / 40))) {
      for (let x = 4; x < canvas.width; x += Math.max(1, Math.floor(canvas.width / 40))) {
        const [r, g, b] = context.getImageData(x, y, 1, 1).data;
        seen.add(((r ?? 0) << 16) | ((g ?? 0) << 8) | (b ?? 0));
      }
    }
    return seen.size;
  });
}

test('the screen of an isolated computer turns on, shows its desktop and takes the pointer', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, engine: 'host', env });
    // What goes wrong while drawing the screen is said in the interface's console.
    page.on('console', (message) => {
      if (message.type() === 'error') console.log(`[interface] ${message.text()}`);
    });
    page.on('pageerror', (error) => console.log(`[interface] ${error.message}`));
    await createBot(page, 'Screeny', 'full', { kind: 'container' });
    const panel = await openComputer(page, 'Screen');
    await expect(panel.getByText('Screeny’s screen')).toBeVisible();
    await shot(page, 'c50-screen-off');
    await panel.getByTestId('screen-start').click();
    // The first time installs the desktop in the computer.
    const screen = panel.getByTestId('screen');
    await expect(screen).toBeVisible({ timeout: 10 * 60_000 });
    await expect.poll(() => coloursOnScreen(page), { timeout: 120_000 }).toBeGreaterThan(8);
    await page.waitForTimeout(4000);
    await shot(page, 'c51-screen-watching');

    // Nothing but a socket file carries the screen: no port listens in the computer.
    expect(inComputer('test -S /tmp/kozmo-screen.sock && stat -c %a /tmp/kozmo-screen.sock')).toBe(
      '600',
    );
    expect(inComputer('awk \'NR>1 && $4=="0A"\' /proc/net/tcp /proc/net/tcp6 | wc -l')).toBe('0');

    // Watching does not move the pointer of the computer; taking control does.
    inComputer(
      'export DEBIAN_FRONTEND=noninteractive; apt-get install -y -qq xdotool >/dev/null 2>&1',
    );
    const pointer = (): string =>
      inComputer('DISPLAY=:1 xdotool getmouselocation --shell | head -2 | tr "\\n" " "');
    const canvas = screen.locator('canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('The screen has no picture');
    const before = pointer();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(600);
    expect(pointer()).toBe(before);

    await screen.getByRole('button', { name: 'Take control' }).click();
    await expect(screen).toHaveAttribute('data-control', 'true');
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(pointer, { timeout: 10_000 }).not.toBe(before);
    // What the person types reaches the program that has the focus on the screen.
    inComputer(
      'DISPLAY=:1 nohup xfce4-terminal --title=kozmo-typing -e "sh -c \\"cat > /tmp/typed.txt\\"" >/dev/null 2>&1 &',
    );
    await expect
      .poll(() => inComputer('DISPLAY=:1 xdotool search --name kozmo-typing | head -1'), {
        timeout: 30_000,
      })
      .toMatch(/^\d+$/);
    inComputer('DISPLAY=:1 xdotool search --name kozmo-typing windowactivate --sync');
    await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await page.keyboard.type('hello from the person');
    await page.keyboard.press('Enter');
    await expect
      .poll(() => inComputer('cat /tmp/typed.txt 2>/dev/null'), { timeout: 15_000 })
      .toContain('hello from the person');
    await shot(page, 'c52-screen-control');

    // The whole window, and back.
    await screen.getByRole('button', { name: 'You are in control' }).click();
    const geometry = (): string => inComputer('DISPLAY=:1 xdotool getdisplaygeometry');
    expect(geometry()).toBe('1280 800');
    await screen.getByRole('button', { name: 'Full window' }).click();
    // The screen covers the window, and the desktop takes its size.
    const window = page.viewportSize() ?? { width: 1280, height: 720 };
    await expect
      .poll(async () => (await screen.boundingBox())?.width ?? 0)
      .toBeGreaterThan(window.width - 4);
    await expect.poll(geometry, { timeout: 20_000 }).not.toBe('1280 800');
    await page.waitForTimeout(1500);
    await shot(page, 'c53-screen-full');
    await screen.getByRole('button', { name: 'Back to the panel' }).click();

    await screen.getByRole('button', { name: 'Turn off' }).click();
    await expect(panel.getByTestId('screen-start')).toBeVisible();
    await expect.poll(() => inComputer('test -S /tmp/kozmo-screen.sock; echo $?')).toBe('1');

    // Delete the bot and its computer.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Edit Screeny' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Screeny' });
    await editor.getByRole('tab', { name: 'Archive or delete' }).click();
    await editor.getByRole('button', { name: 'Delete…' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByRole('checkbox').check();
    await confirm.getByRole('textbox').fill('Screeny');
    await confirm.getByRole('button', { name: 'Delete Screeny' }).click();
    await expect(page.getByTestId('bot-item')).toHaveCount(0);
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
