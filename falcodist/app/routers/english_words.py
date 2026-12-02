"""English word pools: the pool list and words by id. The browser rolls which ids (ui/js/random)."""

from typing import List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from ..logic.word_pool import MAX_BATCH, pools, words

router = APIRouter(prefix="/api/practice/english", tags=["english_words"])


class WordIds(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: List[int] = Field(min_length=1, max_length=MAX_BATCH)


@router.get("/pools")
def english_pools():
    """Every pool as {name, first_id, size, older}."""
    return {"pools": pools()}


@router.post("/words")
def english_words(body: WordIds):
    """The words of `ids`, in order."""
    try:
        return {"words": words(body.ids)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
