import test from "node:test";
import assert from "node:assert/strict";
import { listCharacters, findCharacter, getCharacter } from "../src/ai/characters.js";
import { resolveCharacterImage } from "../src/ai/characterImage.js";

test("catálogo mantém os 209 personagens cadastrados após a expansão", () => {
    const characters = listCharacters();
    assert.equal(characters.length, 209);
});

test("todos os personagens têm identificadores únicos e dados essenciais", () => {
    const characters = listCharacters();
    const ids = characters.map(character => character.id);

    assert.equal(new Set(ids).size, ids.length, "não deve haver IDs duplicados");

    for (const character of characters) {
        assert.ok(character.id?.trim(), "personagem sem ID");
        assert.ok(character.name?.trim(), `nome ausente para ${character.id}`);
        assert.ok(character.description?.trim(), `descrição ausente para ${character.id}`);
        assert.ok(Array.isArray(character.aliases), `aliases inválidos para ${character.id}`);

        const fullCharacter = getCharacter(character.id);
        assert.ok(fullCharacter, `perfil completo ausente para ${character.id}`);
        assert.ok(fullCharacter.systemPrompt?.trim(), `systemPrompt vazio para ${character.id}`);
    }
});

test("busca encontra personagens por ID, nome e alias", () => {
    const furina = getCharacter("furina");
    assert.ok(furina);
    assert.equal(findCharacter("furina")?.id, furina.id);
    assert.equal(findCharacter(furina.name)?.id, furina.id);
    assert.equal(findCharacter("Anby Demara")?.id, "anby-demara");
    assert.equal(findCharacter("Nicole Demara")?.id, "nicole-demara");
    assert.equal(findCharacter("Perlica")?.id, "perlica");

    if (furina.aliases.length > 0) {
        assert.equal(findCharacter(furina.aliases[0])?.id, furina.id);
    }
});

test("busca ignora espaços externos e diferenças entre maiúsculas e minúsculas", () => {
    assert.equal(findCharacter("  FURINA  ")?.id, "furina");
    assert.equal(findCharacter("") , null);
    assert.equal(findCharacter("   "), null);
});

test("nenhum personagem possui imagem automática ou predefinida", async () => {
    for (const character of listCharacters()) {
        assert.equal(character.imageUrl, undefined, `imagem predefinida encontrada para ${character.id}`);
        assert.equal(await resolveCharacterImage(getCharacter(character.id)), null);
    }
});

test("aliases e nomes não apontam para personagens diferentes", () => {
    const ownerByAlias = new Map();

    for (const character of listCharacters()) {
        const terms = [character.id, character.name, ...character.aliases];
        for (const term of terms) {
            const normalized = Array.from(term.normalize("NFD"))
                .filter(characterPart => {
                    const codePoint = characterPart.codePointAt(0);
                    return codePoint < 0x0300 || codePoint > 0x036f;
                })
                .join("")
                .toLocaleLowerCase("pt-BR")
                .trim();
            const previousOwner = ownerByAlias.get(normalized);
            assert.ok(
                previousOwner === undefined || previousOwner === character.id,
                `alias duplicado "${term}" entre ${previousOwner} e ${character.id}`
            );
            ownerByAlias.set(normalized, character.id);
        }
    }
});

