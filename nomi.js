// nomi.js: dal nome del giocatore sceglie tra la carta del contadino e quella della contadina.
// È solo un'ipotesi di partenza: nella stanza ognuno può cambiarla.
const guessFarmer = (() => {
  // Nomi che finiscono in «a» ma di solito sono maschili
  const MALE = new Set(`luca gianluca pierluca andrea gianandrea pierandrea nicola mattia matia elia enea tobia battista
    gianbattista giambattista giovanbattista barnaba giona jona isaia geremia zaccaria leonida gianmaria giammaria evangelista
    cosma attila luka nikola nikita ilia ilya sasha misha joshua noa mustafa musa moussa issa papa andria fra`.split(/\s+/));
  // Nomi e diminutivi femminili che non finiscono in «a»
  const FEMALE = new Set(`giusy giusi mary rosy susy susi stefy stefi steffy katy kety kati betty betti lilly lily lilli milly
    molly polly holly dolly patty patti titty emy emi ely eli elly nelly kelly sally nancy wendy cindy sandy emily amy daisy lucy
    lety leti ceci giuly giuli marty marti vicky vichi kitty tracy stacy maddy ivy evi evy heidi mimi lulu sofi sary vale vero ludo
    alice beatrice berenice clarice bice irene marlene selene rachele adele agnese matilde clotilde adelaide elide dafne daphne
    penelope ariadne zoe cloe chloe noemi naomi miriam miryam mariam maryam meryem ester esther carmen rachel sharon nicole nicol
    micol michelle gaelle noelle isabelle gabrielle danielle emmanuelle estelle giselle desiree deborah sarah hannah karen ingrid
    astrid iris doris luz mercedes dolores pilar maribel isabel raquel judith edith elizabeth elisabeth meg kim jennifer jenny
    louise eloise marie rosemarie annemarie catherine caroline christine celine pauline nadine jacqueline josephine jasmine yasmine
    yasmin charlotte juliette odette ivette yvonne ines agnes nives solange soledad consuelo fleur nour noor ikram ruth sue kate
    cate jane anne rose grace joyce abigail naike nike cleo ebe giuditte sophie amelie melanie stephanie valerie emilie julie
    lucie elodie aurelie nathalie natalie virginie rosalie`.split(/\s+/));

  return name => {
    const words = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z]+/g) || [];
    if (words.length > 1 && words[0] === "la") return "contadina";
    if (words.length > 1 && words[0] === "il") return "contadino";
    const first = words[0] || "";
    if (FEMALE.has(first)) return "contadina";
    return first.length > 2 && first.endsWith("a") && !MALE.has(first) ? "contadina" : "contadino";
  };
})();
