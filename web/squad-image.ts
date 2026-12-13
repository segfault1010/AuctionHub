import type { Lineup, Player, Squad } from './room';

export async function downloadSquad(team: Squad, players: Record<string, Player>, lineup?: Lineup) {
  const logo = new Image();
  logo.src = '/teams/' + team.id + '.webp';
  await logo.decode().catch(() => undefined);

  const canvas = document.createElement('canvas');
  const width = 1100;
  const rowHeight = 57;
  const starterIds = lineup?.xi ?? [];
  const reserves = team.roster.filter(id => !starterIds.includes(id));
  const firstColumn = lineup ? starterIds : reserves.slice(0, Math.ceil(reserves.length / 2));
  const secondColumn = lineup ? reserves : reserves.slice(firstColumn.length);
  const rows = Math.max(1, firstColumn.length, secondColumn.length);
  canvas.width = width;
  canvas.height = 350 + rows * rowHeight;
  const canvasContext = canvas.getContext('2d');
  if (!canvasContext) throw new Error('Image export is unavailable.');
  const context = canvasContext;

  function drawText(value: string, x: number, y: number, font: string, color = '#fff', maxWidth = width - x - 48) {
    context.font = font + ' system-ui, sans-serif';
    context.fillStyle = color;
    context.fillText(value, x, y, maxWidth);
  }

  context.fillStyle = '#141c26';
  context.fillRect(0, 0, width, canvas.height);
  context.fillStyle = team.color;
  context.fillRect(0, 0, width, 14);
  context.fillStyle = '#fff';
  context.beginPath();
  context.roundRect(48, 47, 92, 92, 14);
  context.fill();
  if (logo.naturalWidth > 0) {
    const scale = 74 / Math.max(logo.naturalWidth, logo.naturalHeight);
    const logoWidth = logo.naturalWidth * scale;
    const logoHeight = logo.naturalHeight * scale;
    context.drawImage(logo, 94 - logoWidth / 2, 93 - logoHeight / 2, logoWidth, logoHeight);
  } else {
    drawText(team.id, 63, 103, 'bold 24px', '#141c26', 62);
  }
  drawText('AUCTIONHUB · IPL SQUAD', 164, 70, 'bold 18px', '#aab7ca');
  drawText(team.name, 164, 120, 'bold 43px');

  context.fillStyle = '#263447';
  context.fillRect(48, 165, width - 96, 92);
  drawText('IMPACT PLAYER', 69, 196, 'bold 17px', '#c2cfe1');
  const name = (id: string) => players[id]?.name ?? id;
  drawText(lineup?.impact ? name(lineup.impact.in) + ' replaces ' + name(lineup.impact.out)
    : lineup ? 'No Impact Player selected' : 'Lineup pending', 69, 233, 'bold 25px');

  function drawColumn(ids: string[], x: number, title: string) {
    drawText(title, x, 298, 'bold 20px', '#c2cfe1');
    ids.forEach((id, index) => {
      const y = 314 + index * rowHeight;
      context.fillStyle = index % 2 ? '#1d2936' : '#243242';
      context.fillRect(x, y, 488, rowHeight - 2);
      drawText(name(id), x + 13, y + 24, 'bold 21px', '#fff', 462);
      const detail = [players[id]?.role, players[id]?.overseas && 'Overseas', lineup?.impact?.in === id && 'Impact Player'];
      drawText(detail.filter(Boolean).join(' · '), x + 13, y + 45, '16px', '#c2cfe1', 462);
    });
  }
  drawColumn(firstColumn, 48, lineup ? 'PLAYING XI' : 'SQUAD');
  drawColumn(secondColumn, 564, lineup ? 'RESERVES' : '');

  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Image export is unavailable.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = team.id.toLowerCase() + '-squad.png';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}
