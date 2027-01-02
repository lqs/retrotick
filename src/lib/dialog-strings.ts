// Words of the common dialogs, in the languages of the page

import { loadSettings } from './regional-settings';

const KEYS = [
  'color', 'basicColors', 'customColors', 'defineColors', 'addColor', 'solid', 'hue', 'saturation', 'luminosity', 'red', 'green', 'blue',
  'font', 'fontName', 'fontStyle', 'size', 'effects', 'strikeout', 'underline', 'colorLabel', 'sample', 'script',
  'regular', 'italic', 'bold', 'boldItalic',
  'wholeWord', 'matchCase', 'direction', 'up', 'down',
  'help', 'noSuchFont', 'sizeLimits', 'fileNotFound', 'createFile', 'readOnly', 'noPrinter',
] as const;
/** The 16 colors that a font can have */
const COLOR_NAMES = 16;

export type DialogStrings = Record<(typeof KEYS)[number], string> & { colorNames: string[] };

const TEXTS: Record<number, string[]> = {
  0x0409: [
    'Color', 'Basic colors:', 'Custom colors:', 'Define Custom Colors >>', 'Add to Custom Colors', 'Color|Solid', 'Hue:', 'Sat:', 'Lum:', 'Red:', 'Green:', 'Blue:',
    'Font', 'Font:', 'Font style:', 'Size:', 'Effects', 'Strikeout', 'Underline', 'Color:', 'Sample', 'Script:',
    'Regular', 'Italic', 'Bold', 'Bold Italic', 'Match whole word only', 'Match case', 'Direction', 'Up', 'Down',
    'Help', 'There is no font with that name.\nChoose a font from the list of fonts.', 'Size must be between {0} and {1} points.',
    '{0}\nFile not found.\nPlease verify the correct file name was given.', '{0}\nThis file does not exist.\n\nCreate the file?', 'Open as read-only',
    'Before you can perform printer-related tasks such as page setup or printing a document, you need to install a printer.',
    'Black', 'Maroon', 'Green', 'Olive', 'Navy', 'Purple', 'Teal', 'Gray', 'Silver', 'Red', 'Lime', 'Yellow', 'Blue', 'Fuchsia', 'Aqua', 'White',
  ],
  0x040C: [
    'Couleurs', 'Couleurs de base :', 'Couleurs personnalisées :', 'Définir les couleurs personnalisées >>', 'Ajouter aux couleurs personnalisées', 'Couleur|Unie', 'Teinte :', 'Satur. :', 'Lum. :', 'Rouge :', 'Vert :', 'Bleu :',
    'Police', 'Police :', 'Style :', 'Taille :', 'Effets', 'Barré', 'Souligné', 'Couleur :', 'Exemple', 'Script :',
    'Normal', 'Italique', 'Gras', 'Gras italique', 'Mot entier uniquement', 'Respecter la casse', 'Direction', 'Haut', 'Bas',
    'Aide', 'Aucune police ne porte ce nom.\nChoisissez une police dans la liste.', 'La taille doit être comprise entre {0} et {1} points.',
    '{0}\nFichier introuvable.\nVérifiez que le nom de fichier est correct.', '{0}\nCe fichier n\'existe pas.\n\nVoulez-vous le créer ?', 'Ouvrir en lecture seule',
    'Avant de pouvoir effectuer des tâches liées à l\'impression, comme la mise en page ou l\'impression d\'un document, vous devez installer une imprimante.',
    'Noir', 'Marron', 'Vert', 'Vert olive', 'Bleu marine', 'Violet', 'Sarcelle', 'Gris', 'Argent', 'Rouge', 'Citron vert', 'Jaune', 'Bleu', 'Fuchsia', 'Bleu-vert', 'Blanc',
  ],
  0x0407: [
    'Farbe', 'Grundfarben:', 'Benutzerdefinierte Farben:', 'Farben definieren >>', 'Farben hinzufügen', 'Farbe|Basis', 'Farbt.:', 'Sätt.:', 'Hell.:', 'Rot:', 'Grün:', 'Blau:',
    'Schriftart', 'Schriftart:', 'Schriftschnitt:', 'Schriftgrad:', 'Effekte', 'Durchgestrichen', 'Unterstrichen', 'Farbe:', 'Beispiel', 'Skript:',
    'Standard', 'Kursiv', 'Fett', 'Fett Kursiv', 'Nur ganzes Wort suchen', 'Groß-/Kleinschreibung', 'Suchrichtung', 'Nach oben', 'Nach unten',
    'Hilfe', 'Es gibt keine Schriftart mit diesem Namen.\nWählen Sie eine Schriftart aus der Liste.', 'Der Schriftgrad muss zwischen {0} und {1} Punkt liegen.',
    '{0}\nDie Datei wurde nicht gefunden.\nStellen Sie sicher, dass der Dateiname richtig ist.', '{0}\nDiese Datei existiert nicht.\n\nMöchten Sie sie erstellen?', 'Schreibgeschützt öffnen',
    'Bevor Sie eine Seite einrichten oder ein Dokument drucken können, müssen Sie einen Drucker installieren.',
    'Schwarz', 'Rotbraun', 'Grün', 'Olivgrün', 'Marineblau', 'Violett', 'Blaugrün', 'Grau', 'Silber', 'Rot', 'Gelbgrün', 'Gelb', 'Blau', 'Fuchsia', 'Aquamarin', 'Weiß',
  ],
  0x0C0A: [
    'Color', 'Colores básicos:', 'Colores personalizados:', 'Definir colores personalizados >>', 'Agregar a los colores personalizados', 'Color|Sólido', 'Matiz:', 'Sat.:', 'Lum.:', 'Rojo:', 'Verde:', 'Azul:',
    'Fuente', 'Fuente:', 'Estilo de fuente:', 'Tamaño:', 'Efectos', 'Tachado', 'Subrayado', 'Color:', 'Ejemplo', 'Alfabeto:',
    'Normal', 'Cursiva', 'Negrita', 'Negrita cursiva', 'Solo palabras completas', 'Mayúsculas y minúsculas', 'Dirección', 'Arriba', 'Abajo',
    'Ayuda', 'No hay ninguna fuente con ese nombre.\nElija una fuente de la lista.', 'El tamaño debe estar entre {0} y {1} puntos.',
    '{0}\nNo se encontró el archivo.\nCompruebe que el nombre es correcto.', '{0}\nEste archivo no existe.\n\n¿Desea crearlo?', 'Abrir como solo lectura',
    'Antes de configurar la página o imprimir un documento, debe instalar una impresora.',
    'Negro', 'Granate', 'Verde', 'Oliva', 'Azul marino', 'Púrpura', 'Verde azulado', 'Gris', 'Plata', 'Rojo', 'Lima', 'Amarillo', 'Azul', 'Fucsia', 'Aguamarina', 'Blanco',
  ],
  0x0411: [
    '色の設定', '基本色:', '作成した色:', '色の作成 >>', '色の追加', '色|純色', '色合い:', '鮮やかさ:', '明るさ:', '赤:', '緑:', '青:',
    'フォントの指定', 'フォント名:', 'スタイル:', 'サイズ:', '文字飾り', '取り消し線', '下線', '色:', 'サンプル', '書体の種類:',
    '標準', '斜体', '太字', '太字 斜体', '単語単位で探す', '大文字と小文字を区別する', '検索する方向', '上へ', '下へ',
    'ヘルプ', 'その名前のフォントはありません。\n一覧からフォントを選択してください。', 'サイズは {0} から {1} ポイントの間で指定してください。',
    '{0}\nファイルが見つかりません。\n正しいファイル名かどうかを確認してください。', '{0}\nこのファイルは存在しません。\n\n作成しますか?', '読み取り専用で開く',
    'ページ設定やドキュメントの印刷など、プリンタに関連する作業を行うには、プリンタをインストールしておく必要があります。',
    '黒', '茶', '緑', 'オリーブ', '紺', '紫', '青緑', '灰色', '銀色', '赤', '黄緑', '黄', '青', '赤紫', '水色', '白',
  ],
  0x0804: [
    '颜色', '基本颜色:', '自定义颜色:', '规定自定义颜色 >>', '添加到自定义颜色', '颜色|纯色', '色调:', '饱和度:', '亮度:', '红:', '绿:', '蓝:',
    '字体', '字体:', '字形:', '大小:', '效果', '删除线', '下划线', '颜色:', '示例', '字符集:',
    '常规', '斜体', '粗体', '粗斜体', '全字匹配', '区分大小写', '方向', '向上', '向下',
    '帮助', '没有使用该名称的字体。\n请从字体列表中选择字体。', '大小必须介于 {0} 和 {1} 点之间。',
    '{0}\n找不到文件。\n请检查文件名是否正确。', '{0}\n该文件不存在。\n\n要创建该文件吗?', '以只读方式打开',
    '在进行页面设置或打印文档等与打印机有关的操作之前,必须先安装打印机。',
    '黑色', '深红色', '绿色', '橄榄色', '藏青色', '紫色', '青色', '灰色', '银色', '红色', '浅绿色', '黄色', '蓝色', '紫红色', '浅蓝色', '白色',
  ],
  0x0416: [
    'Cor', 'Cores básicas:', 'Cores personalizadas:', 'Definir cores personalizadas >>', 'Adicionar às cores personalizadas', 'Cor|Sólida', 'Matiz:', 'Sat.:', 'Lum.:', 'Verm.:', 'Verde:', 'Azul:',
    'Fonte', 'Fonte:', 'Estilo da fonte:', 'Tamanho:', 'Efeitos', 'Riscado', 'Sublinhado', 'Cor:', 'Exemplo', 'Script:',
    'Normal', 'Itálico', 'Negrito', 'Negrito itálico', 'Coincidir palavra inteira', 'Diferenciar maiúsc./minúsc.', 'Direção', 'Acima', 'Abaixo',
    'Ajuda', 'Não há fonte com esse nome.\nEscolha uma fonte na lista.', 'O tamanho deve estar entre {0} e {1} pontos.',
    '{0}\nArquivo não encontrado.\nVerifique se o nome está correto.', '{0}\nEste arquivo não existe.\n\nDeseja criá-lo?', 'Abrir como somente leitura',
    'Antes de configurar a página ou imprimir um documento, é necessário instalar uma impressora.',
    'Preto', 'Vinho', 'Verde', 'Verde-oliva', 'Azul-marinho', 'Roxo', 'Azul-petróleo', 'Cinza', 'Prata', 'Vermelho', 'Verde-limão', 'Amarelo', 'Azul', 'Fúcsia', 'Azul-piscina', 'Branco',
  ],
  0x0410: [
    'Colore', 'Colori di base:', 'Colori personalizzati:', 'Definisci colori personalizzati >>', 'Aggiungi ai colori personalizzati', 'Colore|Tinta unita', 'Tonalità:', 'Satur.:', 'Lumin.:', 'Rosso:', 'Verde:', 'Blu:',
    'Carattere', 'Tipo di carattere:', 'Stile:', 'Dimensione:', 'Effetti', 'Barrato', 'Sottolineato', 'Colore:', 'Esempio', 'Script:',
    'Normale', 'Corsivo', 'Grassetto', 'Grassetto corsivo', 'Solo parole intere', 'Maiuscole/minuscole', 'Direzione', 'Su', 'Giù',
    'Guida', 'Non esiste un tipo di carattere con questo nome.\nSceglierne uno dall\'elenco.', 'La dimensione deve essere compresa tra {0} e {1} punti.',
    '{0}\nImpossibile trovare il file.\nVerificare che il nome sia corretto.', '{0}\nIl file non esiste.\n\nCrearlo?', 'Apri in sola lettura',
    'Prima di impostare la pagina o stampare un documento è necessario installare una stampante.',
    'Nero', 'Marrone', 'Verde', 'Verde oliva', 'Blu scuro', 'Viola', 'Verde acqua', 'Grigio', 'Argento', 'Rosso', 'Verde limone', 'Giallo', 'Blu', 'Fucsia', 'Acqua', 'Bianco',
  ],
  0x0415: [
    'Kolor', 'Kolory podstawowe:', 'Kolory niestandardowe:', 'Definiuj kolory niestandardowe >>', 'Dodaj do kolorów niestandardowych', 'Kolor|Jednolity', 'Odcień:', 'Nasyc.:', 'Jaskr.:', 'Czerw.:', 'Ziel.:', 'Nieb.:',
    'Czcionka', 'Czcionka:', 'Styl czcionki:', 'Rozmiar:', 'Efekty', 'Przekreślenie', 'Podkreślenie', 'Kolor:', 'Przykład', 'Skrypt:',
    'Normalny', 'Kursywa', 'Pogrubiony', 'Pogrubiona kursywa', 'Uwzględniaj całe wyrazy', 'Uwzględniaj wielkość liter', 'Kierunek', 'W górę', 'W dół',
    'Pomoc', 'Nie ma czcionki o tej nazwie.\nWybierz czcionkę z listy.', 'Rozmiar musi mieścić się między {0} a {1} punktów.',
    '{0}\nNie można odnaleźć pliku.\nSprawdź, czy podano poprawną nazwę.', '{0}\nTen plik nie istnieje.\n\nCzy chcesz go utworzyć?', 'Otwórz tylko do odczytu',
    'Przed ustawieniem strony lub wydrukowaniem dokumentu należy zainstalować drukarkę.',
    'Czarny', 'Bordowy', 'Zielony', 'Oliwkowy', 'Granatowy', 'Purpurowy', 'Zielonomodry', 'Szary', 'Srebrny', 'Czerwony', 'Limonowy', 'Żółty', 'Niebieski', 'Fuksja', 'Akwamaryna', 'Biały',
  ],
  0x0412: [
    '색', '기본 색:', '사용자 지정 색:', '사용자 지정 색 만들기 >>', '사용자 지정 색에 추가', '색|단색', '색상:', '채도:', '명도:', '빨강:', '녹색:', '파랑:',
    '글꼴', '글꼴:', '글꼴 스타일:', '크기:', '효과', '취소선', '밑줄', '색:', '보기', '스크립트:',
    '보통', '기울임꼴', '굵게', '굵은 기울임꼴', '단어 단위로', '대/소문자 구분', '방향', '위로', '아래로',
    '도움말', '그 이름의 글꼴이 없습니다.\n목록에서 글꼴을 선택하십시오.', '크기는 {0}에서 {1}포인트 사이여야 합니다.',
    '{0}\n파일을 찾을 수 없습니다.\n파일 이름이 정확한지 확인하십시오.', '{0}\n이 파일이 없습니다.\n\n만드시겠습니까?', '읽기 전용으로 열기',
    '페이지 설정이나 문서 인쇄 등 프린터 관련 작업을 하려면 프린터를 설치해야 합니다.',
    '검정', '밤색', '녹색', '황록색', '남색', '자주', '청록', '회색', '은색', '빨강', '라임색', '노랑', '파랑', '자홍', '바다색', '흰색',
  ],
};
const ENGLISH = 0x0409, PRIMARY_LANGUAGE = 0x3FF;

const known = new Map<number, DialogStrings>();

/** The words in the language that the user has chosen */
export function dialogStrings(): DialogStrings {
  const { localeId } = loadSettings(), languages = Object.keys(TEXTS).map(Number);
  const language = languages.find(id => id === localeId) ?? languages.find(id => (id & PRIMARY_LANGUAGE) === (localeId & PRIMARY_LANGUAGE)) ?? ENGLISH;
  let strings = known.get(language);
  if (!strings) {
    const texts = TEXTS[language];
    strings = { ...Object.fromEntries(KEYS.map((key, i) => [key, texts[i]])), colorNames: texts.slice(KEYS.length, KEYS.length + COLOR_NAMES) } as DialogStrings;
    known.set(language, strings);
  }
  return strings;
}
