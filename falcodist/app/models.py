from pydantic import BaseModel
from typing import Optional

class ModelDownloadRequest(BaseModel):
    model_id: Optional[str] = None
    model_type: Optional[str] = None

class ModelSelectRequest(BaseModel):
    model_id: str

class ModelDeleteRequest(BaseModel):
    model_id: str
